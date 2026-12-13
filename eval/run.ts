import { execFile } from "node:child_process";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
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

// Written into held-out runs only: the first run predates the two decide
// rules and its items were read by the operator, so its number must not
// be read as the post-fix gate and those items now sit in tuning.
export const HELDOUT_DISCLOSURE =
  "First run scored 78.26% (0.7826) on the original 20 held-out items before the two decide rules were added; the operator read its five errors and those 20 items moved to tuning. The final number comes from fresh held-out items written after that reading, measured in one complete live run.";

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

  // Each run starts empty and finishes in one go: rows live only in
  // memory until the whole split completes, so nothing is ever read back
  // and a partial run writes nothing.
  const startedMs = nowMs();
  const startedAt = new Date(startedMs).toISOString();
  const commit = await readCommit(cwd);

  const flat: EvalAskResult[] = [];

  for (const item of splitItems) {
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
      throw new EvalUsageError(
        "model_error",
        1,
        `All ${CONFIG.k} samples failed for eval item "${item.id}".`,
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
          final_class: AskClassSchema.parse("ambiguous"),
          grounded: false,
          boundary_confirmed: item.boundary_confirmed,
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
        final_class: predicted.class,
        grounded: predicted.grounded,
        boundary_confirmed: item.boundary_confirmed,
        ...(predicted.estimate?.basis ? { estimate_basis: predicted.estimate.basis } : {}),
        verified_clauses: verifiedClauses,
        quoted_price: predicted.estimate?.price ?? null,
        auto_replied: predicted.decision?.rule === "P2",
        segmentation_mismatch: false,
      };
    });

    flat.push(...rows);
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

  const meta: EvalMeta = {
    model,
    k: CONFIG.k,
    temperature: CONFIG.temperature,
    split,
    started_at: startedAt,
    duration_ms: Math.max(0, nowMs() - startedMs),
    commit,
    ...(gate !== null ? { gate } : {}),
    ...(split === "heldout" ? { disclosure: HELDOUT_DISCLOSURE } : {}),
  };

  if (split === "heldout") {
    const lastRun = { meta, items: flat, metrics };
    await writeFile(
      join(evalDir, "last_run.json"),
      `${JSON.stringify(lastRun, null, 2)}\n`,
      "utf8",
    );
  }

  return { meta, metrics, gate };
}
