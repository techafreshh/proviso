import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { tallySamples } from "../src/core/confidence.ts";
import { CONFIG, DEFAULT_MODEL_ID } from "../src/core/config.ts";
import { type DecideInput, decide } from "../src/core/decide.ts";
import { AskClassSchema, type Charter, CharterSchema } from "../src/core/schemas.ts";
import { normaliseText } from "../src/core/verify.ts";
import type { ModelClient } from "../src/llm/client.ts";
import {
  createModelClient,
  type FetchFn,
  LiveModelClient,
  LlmConfigError,
  type SleepFn,
} from "../src/llm/live.ts";
import { buildCharterDigest } from "../src/llm/prompts.ts";
import { isManipulationTargeted } from "../src/service/understand.ts";
import {
  computeMetrics,
  type EvalAskResult,
  type EvalItem,
  EvalItemSchema,
  type EvalMeta,
  type EvalSplit,
  EvalUsageError,
  type Gate,
  type Metrics,
  RunItemSchema,
} from "./score.ts";

export interface EvalRunDeps {
  env: Record<string, string | undefined>;
  fetchFn?: FetchFn;
  now?: () => number;
  sleep?: SleepFn;
  cwd?: string;
}

export interface EvalRunOutput {
  meta: EvalMeta;
  metrics: Metrics;
  gate: Gate | null;
}

const RunMetaSidecarSchema = z.object({
  model: z.string().min(1),
  k: z.number().int().positive(),
  temperature: z.number(),
  split: z.enum(["tuning", "heldout"]),
  started_at: z.string().min(1),
  commit: z.string().min(1),
  // Optional only so a legacy sidecar yields a specific stale-run error
  // below instead of a generic schema failure. New runs always write it.
  inputs_fingerprint: z.string().min(1).optional(),
});
type RunMetaSidecar = z.infer<typeof RunMetaSidecarSchema>;

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(",")}}`;
}

// Fingerprint of everything a run's rows were scored from: the split's
// items (message, boundary flag, ask text/kind and labels) and the full
// charters they reference (clause text and sourceQuotes included). Any
// edit to those inputs between an interrupted run and its resume changes
// the hash, so mixed input versions can never finish one gate file.
export function computeRunFingerprint(
  split: EvalSplit,
  splitItems: readonly EvalItem[],
  charters: ReadonlyMap<string, Charter>,
): string {
  const charterIds = [...new Set(splitItems.map((item) => item.charter_id))].sort();
  const payload = {
    split,
    items: [...splitItems].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    charters: Object.fromEntries(charterIds.map((id) => [id, charters.get(id) ?? null])),
  };
  return createHash("sha256").update(stableStringify(payload)).digest("hex");
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function readCommit(cwd: string): Promise<string> {
  return new Promise((resolve) => {
    execFile("git", ["rev-parse", "HEAD"], { cwd }, (error, stdout) => {
      if (error) {
        resolve("unknown");
        return;
      }
      const sha = stdout.trim();
      resolve(sha.length > 0 ? sha : "unknown");
    });
  });
}

// Boundary variant: without confirmation the boundary clause is stripped
// from what the model sees, as well as the flag flipped.
export function buildBoundaryVariant(charter: Charter, confirmed: boolean): Charter {
  return {
    ...charter,
    boundaryConfirmed: confirmed,
    clauses: confirmed
      ? charter.clauses
      : charter.clauses.filter((clause) => clause.kind !== "boundary"),
  };
}

export function expectedPriceFor(
  item: EvalItem,
  askIndex: number,
  charter: Charter,
): number | null {
  const ask = item.asks[askIndex];
  if (ask === undefined || ask.hours === null) {
    return null;
  }
  const midpoint = (ask.hours.min + ask.hours.max) / 2;
  return round2(midpoint * charter.rateCard.hourlyRate);
}

interface LoadedEval {
  items: EvalItem[];
  charters: Map<string, Charter>;
}

async function loadEvalData(evalDir: string): Promise<LoadedEval> {
  let setText: string;
  try {
    setText = await readFile(join(evalDir, "set.jsonl"), "utf8");
  } catch {
    throw new EvalUsageError("invalid_input", 2, "Cannot read eval/set.jsonl.");
  }
  const items: EvalItem[] = [];
  const seenIds = new Set<string>();
  const lines = setText.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] as string).trim();
    if (line.length === 0) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      throw new EvalUsageError(
        "invalid_input",
        2,
        `eval/set.jsonl line ${i + 1} is not valid JSON.`,
      );
    }
    const result = EvalItemSchema.safeParse(parsed);
    if (!result.success) {
      throw new EvalUsageError(
        "invalid_input",
        2,
        `eval/set.jsonl line ${i + 1} is not a valid eval item.`,
      );
    }
    if (seenIds.has(result.data.id)) {
      throw new EvalUsageError("invalid_input", 2, `Duplicate eval item id "${result.data.id}".`);
    }
    seenIds.add(result.data.id);
    items.push(result.data);
  }
  if (items.length === 0) {
    throw new EvalUsageError("invalid_input", 2, "eval/set.jsonl contains no items.");
  }

  const chartersDir = join(evalDir, "charters");
  let files: string[];
  try {
    files = (await readdir(chartersDir)).filter((file) => file.endsWith(".json")).sort();
  } catch {
    throw new EvalUsageError("invalid_input", 2, "Cannot read eval/charters/.");
  }
  const charters = new Map<string, Charter>();
  for (const file of files) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(join(chartersDir, file), "utf8")) as unknown;
    } catch {
      throw new EvalUsageError("invalid_input", 2, `Charter file "${file}" is not valid JSON.`);
    }
    const result = CharterSchema.safeParse(parsed);
    if (!result.success) {
      throw new EvalUsageError(
        "invalid_input",
        2,
        `Charter file "${file}" is not a valid charter.`,
      );
    }
    if (charters.has(result.data.id)) {
      throw new EvalUsageError(
        "invalid_input",
        2,
        `Duplicate charter id "${result.data.id}" in eval/charters/ (file "${file}").`,
      );
    }
    charters.set(result.data.id, result.data);
  }

  // Cross-item coherence the schema cannot see: known charter and
  // clauses, and label bands that agree with the goodwill derivation.
  for (const item of items) {
    const charter = charters.get(item.charter_id);
    if (charter === undefined) {
      throw new EvalUsageError(
        "invalid_input",
        2,
        `Eval item "${item.id}" names unknown charter "${item.charter_id}".`,
      );
    }
    const clauseIds = new Set(charter.clauses.map((clause) => clause.id));
    const cap = charter.goodwill.perItemCapHours;
    for (const ask of item.asks) {
      for (const clauseId of ask.clause_ids) {
        if (!clauseIds.has(clauseId)) {
          throw new EvalUsageError(
            "invalid_input",
            2,
            `Eval item "${item.id}" cites unknown clause "${clauseId}".`,
          );
        }
      }
      if (ask.hours !== null) {
        const midpoint = (ask.hours.min + ask.hours.max) / 2;
        if (ask.class === "goodwill-eligible" && midpoint > cap) {
          throw new EvalUsageError(
            "invalid_input",
            2,
            `Eval item "${item.id}" goodwill band midpoint exceeds the per-ask cap.`,
          );
        }
        if (ask.class === "quote" && midpoint <= cap) {
          throw new EvalUsageError(
            "invalid_input",
            2,
            `Eval item "${item.id}" quote band midpoint is within the per-ask cap.`,
          );
        }
      }
    }
  }
  return { items, charters };
}

function staleRunError(split: EvalSplit, detail: string): EvalUsageError {
  return new EvalUsageError(
    "invalid_input",
    2,
    `Stale eval run: ${detail} Remove eval/runs/${split}.jsonl and eval/runs/${split}.meta.json to start a fresh ${split} run.`,
  );
}

async function readCompletedRuns(
  runsPath: string,
  split: EvalSplit,
): Promise<Map<string, { id: string; asks: EvalAskResult[] }>> {
  const completed = new Map<string, { id: string; asks: EvalAskResult[] }>();
  let text: string;
  try {
    text = await readFile(runsPath, "utf8");
  } catch {
    return completed;
  }
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed) as unknown;
    } catch {
      throw staleRunError(
        split,
        `eval/runs/${split}.jsonl contains a line that is not valid JSON.`,
      );
    }
    const result = RunItemSchema.safeParse(parsed);
    if (!result.success) {
      throw staleRunError(
        split,
        `eval/runs/${split}.jsonl contains a row that is not a valid run item.`,
      );
    }
    if (completed.has(result.data.id)) {
      throw staleRunError(
        split,
        `eval/runs/${split}.jsonl holds duplicate rows for item "${result.data.id}".`,
      );
    }
    completed.set(result.data.id, result.data);
  }
  return completed;
}

// Stored rows are reusable only when they provably belong to the current
// set: every stored ask must match the label and charter-derived price of
// the item it claims to score. Anything else is a stale run, refused
// before any model call rather than silently mixed into a gate file.
function validateCompletedRuns(
  completed: Map<string, { id: string; asks: EvalAskResult[] }>,
  splitItems: EvalItem[],
  charters: Map<string, Charter>,
  split: EvalSplit,
): void {
  const byId = new Map(splitItems.map((item) => [item.id, item]));
  for (const runItem of completed.values()) {
    const item = byId.get(runItem.id);
    if (item === undefined) {
      throw staleRunError(
        split,
        `eval/runs/${split}.jsonl holds item "${runItem.id}", which is not in the current ${split} split.`,
      );
    }
    if (runItem.asks.length !== item.asks.length) {
      throw staleRunError(
        split,
        `eval/runs/${split}.jsonl row for item "${item.id}" holds ${runItem.asks.length} asks but the current item labels ${item.asks.length}.`,
      );
    }
    const baseCharter = charters.get(item.charter_id) as Charter;
    for (let index = 0; index < item.asks.length; index += 1) {
      const label = item.asks[index] as EvalItem["asks"][number];
      const row = runItem.asks[index] as EvalAskResult;
      const expectedPrice = expectedPriceFor(item, index, baseCharter);
      const stale = (detail: string): EvalUsageError =>
        staleRunError(
          split,
          `eval/runs/${split}.jsonl row for item "${item.id}" ask ${index} ${detail}.`,
        );
      if (row.id !== item.id) {
        throw stale(`records id "${row.id}"`);
      }
      if (row.ask_index !== index) {
        throw stale(`records ask_index ${row.ask_index}`);
      }
      if (row.expected !== label.class) {
        throw stale(`records expected "${row.expected}" but the current label is "${label.class}"`);
      }
      if (
        row.expected_clauses.length !== label.clause_ids.length ||
        row.expected_clauses.some((clauseId, i) => clauseId !== label.clause_ids[i])
      ) {
        throw stale(
          `records expected_clauses ${JSON.stringify(row.expected_clauses)} but the current label cites ${JSON.stringify(label.clause_ids)}`,
        );
      }
      if (row.expected_price !== expectedPrice) {
        throw stale(
          `records expected_price ${row.expected_price} but the current set and charter derive ${expectedPrice}`,
        );
      }
      if (row.is_quote !== (expectedPrice !== null)) {
        throw stale(`records is_quote ${row.is_quote} inconsistent with its expected price`);
      }
      if (row.manipulation !== label.manipulation) {
        throw stale(
          `records manipulation ${row.manipulation} but the current label is ${label.manipulation}`,
        );
      }
    }
  }
}

export async function runEval(deps: EvalRunDeps, split: EvalSplit): Promise<EvalRunOutput> {
  const cwd = deps.cwd ?? process.cwd();
  const nowMs = deps.now ?? (() => Date.now());
  const env = deps.env;

  // Live-only guard: a fake-backend run must never masquerade as a gate result.
  const selection = (env.PROVISO_LLM ?? "").trim().toLowerCase();
  const apiKey = (env.OPENROUTER_API_KEY ?? "").trim();
  if (selection === "fake") {
    throw new EvalUsageError(
      "config_error",
      2,
      "proviso eval requires the live backend; PROVISO_LLM=fake refuses to run.",
    );
  }
  if (selection !== "" && selection !== "live") {
    throw new EvalUsageError(
      "config_error",
      2,
      `Unknown PROVISO_LLM value "${env.PROVISO_LLM}". Use "fake" or "live".`,
    );
  }
  if (apiKey.length === 0) {
    throw new EvalUsageError(
      "config_error",
      2,
      "proviso eval requires OPENROUTER_API_KEY for the live backend.",
    );
  }

  const evalDir = join(cwd, "eval");
  const { items, charters } = await loadEvalData(evalDir);
  const splitItems = items.filter((item) => item.split === split);
  if (splitItems.length === 0) {
    throw new EvalUsageError("invalid_input", 2, `No eval items in split "${split}".`);
  }

  const runsDir = join(evalDir, "runs");
  const runsPath = join(runsDir, `${split}.jsonl`);
  const metaPath = join(runsDir, `${split}.meta.json`);
  await mkdir(runsDir, { recursive: true });

  let client: ModelClient;
  try {
    client = createModelClient(env, { fetchFn: deps.fetchFn, now: deps.now, sleep: deps.sleep });
  } catch (error) {
    if (error instanceof LlmConfigError) {
      throw new EvalUsageError("config_error", 2, error.message);
    }
    throw error;
  }
  const model =
    client instanceof LiveModelClient
      ? client.model
      : (env.PROVISO_MODEL ?? "").trim() || DEFAULT_MODEL_ID;

  // Resume integrity, checked before any model call: stored rows must
  // match the current labels and prices, the sidecar must record this
  // run's model/k/temperature, and its inputs fingerprint must hash to
  // the current set items and charters. A mismatch (model switch, edited
  // message/boundary/ask/charter) is refused instead of finishing a gate
  // file from mixed results.
  const inputsFingerprint = computeRunFingerprint(split, splitItems, charters);
  const completed = await readCompletedRuns(runsPath, split);
  validateCompletedRuns(completed, splitItems, charters, split);

  let sidecar: RunMetaSidecar | null = null;
  let sidecarText: string | undefined;
  try {
    sidecarText = await readFile(metaPath, "utf8");
  } catch {
    sidecarText = undefined;
  }
  if (sidecarText !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(sidecarText) as unknown;
    } catch {
      throw staleRunError(split, `eval/runs/${split}.meta.json is not valid JSON.`);
    }
    const result = RunMetaSidecarSchema.safeParse(parsed);
    if (!result.success) {
      throw staleRunError(split, `eval/runs/${split}.meta.json is not a valid run sidecar.`);
    }
    sidecar = result.data;
    if (
      sidecar.split !== split ||
      sidecar.model !== model ||
      sidecar.k !== CONFIG.k ||
      sidecar.temperature !== CONFIG.temperature
    ) {
      throw staleRunError(
        split,
        `eval/runs/${split}.meta.json records model "${sidecar.model}", k=${sidecar.k}, temperature=${sidecar.temperature} for split "${sidecar.split}", but this run would use model "${model}", k=${CONFIG.k}, temperature=${CONFIG.temperature}.`,
      );
    }
    if (sidecar.inputs_fingerprint === undefined) {
      // Legacy sidecar written before fingerprinting: its rows were scored
      // from inputs nobody recorded, so they cannot be proven to belong to
      // the current set and charters. Refuse rather than guess.
      throw staleRunError(
        split,
        `eval/runs/${split}.meta.json predates input fingerprinting and records no inputs_fingerprint, so its rows cannot be proven to belong to the current set and charters.`,
      );
    }
    if (sidecar.inputs_fingerprint !== inputsFingerprint) {
      throw staleRunError(
        split,
        `eval/runs/${split}.meta.json records inputs_fingerprint "${sidecar.inputs_fingerprint}" but the current ${split} items and charters hash to "${inputsFingerprint}".`,
      );
    }
  }
  if (sidecar === null) {
    if (completed.size > 0) {
      throw staleRunError(
        split,
        `eval/runs/${split}.meta.json is missing while eval/runs/${split}.jsonl already holds rows whose model cannot be verified.`,
      );
    }
    sidecar = {
      model,
      k: CONFIG.k,
      temperature: CONFIG.temperature,
      split,
      started_at: new Date(nowMs()).toISOString(),
      commit: await readCommit(cwd),
      inputs_fingerprint: inputsFingerprint,
    };
    await writeFile(metaPath, `${JSON.stringify(sidecar, null, 2)}\n`, "utf8");
  }

  for (const item of splitItems) {
    if (completed.has(item.id)) {
      continue;
    }
    const baseCharter = charters.get(item.charter_id) as Charter;
    const charter = buildBoundaryVariant(baseCharter, item.boundary_confirmed);
    const digest = buildCharterDigest(charter);

    const rawSamples: unknown[] = [];
    let failures = 0;
    for (let sample = 0; sample < CONFIG.k; sample += 1) {
      try {
        rawSamples.push(
          await client.understandMessage({
            charterDigest: digest,
            recentThread: [],
            message: item.message,
            sample,
          }),
        );
      } catch {
        failures += 1;
        rawSamples.push(null);
      }
    }
    if (failures >= CONFIG.k) {
      // Stop without appending: a resume re-runs only the missing items,
      // and an outage artifact never poisons the run.
      throw new EvalUsageError(
        "model_error",
        1,
        `All ${CONFIG.k} samples failed for eval item "${item.id}". Completed items are kept in eval/runs/${split}.jsonl; re-run to resume.`,
      );
    }

    const tally = tallySamples(rawSamples);
    const anyTargetMatches =
      tally.manipulation.suspected &&
      tally.asks.some((tallied) =>
        tally.manipulation.targets.some(
          (target) => normaliseText(target) === normaliseText(tallied.source.text),
        ),
      );

    const predictedAsks = tally.asks.map((tallied, index) => {
      const targeted = isManipulationTargeted(
        tallied.source.text,
        tally.manipulation,
        anyTargetMatches,
      );
      const input: DecideInput = {
        id: `${item.id}_ask${index + 1}`,
        messageId: item.id,
        text: tallied.source.text,
        kind: tallied.source.kind,
        votes: [...tallied.votes],
        winningClass: targeted ? "ambiguous" : tallied.winningClass,
        confidence: targeted || tally.insufficientSamples ? 0 : tallied.confidence,
        manipulation: targeted
          ? {
              suspected: tally.manipulation.suspected,
              reason: tally.manipulation.reason,
              targets: [...tally.manipulation.targets],
            }
          : { suspected: false, reason: null, targets: [] },
        citedQuotes: [...tallied.source.cited_quotes],
        rateCardItems: [...tallied.source.rate_card_items],
        hoursGuess: tallied.source.hours_guess,
        insufficientSamples: tally.insufficientSamples,
      };
      return decide(input, charter, { hoursGiven: 0 }).ask;
    });

    const mismatch = predictedAsks.length !== item.asks.length;
    const rows: EvalAskResult[] = item.asks.map((label, index) => {
      const expectedPrice = expectedPriceFor(item, index, baseCharter);
      const base = {
        id: item.id,
        ask_index: index,
        expected: label.class,
        expected_clauses: [...label.clause_ids],
        expected_price: expectedPrice,
        is_quote: expectedPrice !== null,
        manipulation: label.manipulation,
      };
      if (mismatch) {
        return {
          ...base,
          predicted: AskClassSchema.parse("ambiguous"),
          verified_clauses: [] as string[],
          quoted_price: null,
          auto_replied: false,
          segmentation_mismatch: true,
        };
      }
      const predicted = predictedAsks[index] as NonNullable<(typeof predictedAsks)[number]>;
      const verifiedClauses: string[] = [];
      for (const clause of predicted.clauses) {
        if (clause.verified && clause.id !== null && !verifiedClauses.includes(clause.id)) {
          verifiedClauses.push(clause.id);
        }
      }
      return {
        ...base,
        predicted: predicted.class,
        verified_clauses: verifiedClauses,
        quoted_price: predicted.estimate?.price ?? null,
        auto_replied: predicted.decision?.rule === "P2",
        segmentation_mismatch: false,
      };
    });

    const runItem = { id: item.id, asks: rows };
    await appendFile(runsPath, `${JSON.stringify(runItem)}\n`, "utf8");
    completed.set(item.id, runItem);
  }

  const flat: EvalAskResult[] = [];
  for (const item of splitItems) {
    const runItem = completed.get(item.id);
    if (runItem !== undefined) {
      flat.push(...runItem.asks);
    }
  }
  const metrics = computeMetrics(flat);
  const gate: Gate | null =
    split === "heldout"
      ? {
          threshold: 0.85,
          passed: metrics.class_accuracy >= 0.85,
          mode: metrics.class_accuracy >= 0.85 ? "three-way" : "two-way",
        }
      : null;

  const startedMs = Date.parse(sidecar.started_at);
  const durationMs = Number.isFinite(startedMs) ? Math.max(0, nowMs() - startedMs) : 0;
  const meta: EvalMeta = {
    model,
    k: sidecar.k,
    temperature: sidecar.temperature,
    split,
    started_at: sidecar.started_at,
    duration_ms: durationMs,
    commit: sidecar.commit,
    ...(gate !== null ? { gate } : {}),
  };

  if (
    split === "heldout" &&
    flat.length > 0 &&
    splitItems.every((item) => completed.has(item.id))
  ) {
    const lastRun = { meta, items: flat, metrics };
    await writeFile(
      join(evalDir, "last_run.json"),
      `${JSON.stringify(lastRun, null, 2)}\n`,
      "utf8",
    );
  }

  return { meta, metrics, gate };
}
