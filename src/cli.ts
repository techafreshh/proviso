#!/usr/bin/env tsx
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { runEval } from "../eval/run.ts";
import { EvalUsageError, runScore } from "../eval/score.ts";
import { tallySamples } from "./core/confidence.ts";
import { CONFIG } from "./core/config.ts";
import { decide } from "./core/decide.ts";
import {
  AskKindSchema,
  CharterSchema,
  ClientMessageSchema,
  DecisionSchema,
  type ExtractCharterOutput,
  ManipulationSchema,
  ModelClassSchema,
} from "./core/schemas.ts";
import { verifyClauses } from "./core/verify.ts";
import { type ModelClient, parseExtractCharterOutput } from "./llm/client.ts";
import { createModelClient, type FetchFn, LlmConfigError, type SleepFn } from "./llm/live.ts";
import { buildCharterDigest } from "./llm/prompts.ts";

export interface CliDeps {
  cwd?: string;
  env: Record<string, string | undefined>;
  fetchFn?: FetchFn;
  now?: () => number;
  sleep?: SleepFn;
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
  cwd?: string;
}

type ErrorCode = "usage_error" | "invalid_input" | "config_error" | "model_error";

class CliError extends Error {
  readonly code: ErrorCode;
  readonly exitCode: 1 | 2;

  constructor(code: ErrorCode, exitCode: 1 | 2, message: string) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

const USAGE =
  'Usage: proviso charter --text <file> | proviso classify --charter <file> --message "<text>" | proviso decide <ask.json> | proviso eval --split <tuning|heldout> | proviso score <last_run.json>';

const HELP = {
  usage: USAGE,
  commands: {
    charter:
      "proviso charter --text <file> — extract a charter, with a verification mark per clause",
    classify:
      'proviso classify --charter <file> --message "<text>" — ask records with votes, verification and confidence',
    decide: "proviso decide <ask.json> — the Decision, pure: no network, no database",
    eval: "proviso eval --split heldout — live eval run; writes eval/last_run.json from a complete held-out run",
    score:
      "proviso score eval/last_run.json — metrics recomputed from per-item results, no backend",
  },
  exitCodes: { success: 0, modelError: 1, usageOrInputError: 2 },
};

const DecideInputSchema = z.object({
  id: z.string().min(1),
  messageId: z.string().min(1),
  text: z.string(),
  kind: AskKindSchema,
  votes: z.array(ModelClassSchema),
  winningClass: ModelClassSchema,
  confidence: z.number().min(0).max(1),
  manipulation: ManipulationSchema,
  citedQuotes: z.array(z.string()),
  rateCardItems: z.array(z.string()),
  hoursGuess: z.number().nonnegative().nullable(),
  insufficientSamples: z.boolean().optional(),
});
type DecideInputRecord = z.infer<typeof DecideInputSchema>;

interface ParsedArgs {
  command: string | undefined;
  flags: Map<string, string>;
  positional: string[];
}

const KNOWN_FLAGS = new Set(["text", "charter", "message", "split"]);

// A following token only counts as a missing value when it is itself a known
// flag; a client message may legitimately start with dashes ("--fix ...").
function isKnownFlagToken(value: string): boolean {
  if (!value.startsWith("--")) {
    return false;
  }
  const eq = value.indexOf("=");
  const name = eq >= 0 ? value.slice(2, eq) : value.slice(2);
  return KNOWN_FLAGS.has(name);
}

function parseArgs(argv: string[]): ParsedArgs {
  const [first, ...rest] = argv;
  const flags = new Map<string, string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i] as string;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq >= 0) {
        flags.set(arg.slice(2, eq), arg.slice(eq + 1));
      } else {
        const value = rest[i + 1];
        if (value === undefined || isKnownFlagToken(value)) {
          throw new CliError("usage_error", 2, `Missing value for ${arg}. ${USAGE}`);
        }
        flags.set(arg.slice(2), value);
        i += 1;
      }
    } else {
      positional.push(arg);
    }
  }
  return { command: first, flags, positional };
}

function requireFlag(args: ParsedArgs, name: string): string {
  const value = args.flags.get(name);
  if (value === undefined) {
    throw new CliError("usage_error", 2, `Missing --${name}. ${USAGE}`);
  }
  return value;
}

function rejectExtra(args: ParsedArgs, allowedFlags: string[], positionalCount: number): void {
  for (const key of args.flags.keys()) {
    if (!allowedFlags.includes(key)) {
      throw new CliError("usage_error", 2, `Unknown flag --${key}. ${USAGE}`);
    }
  }
  if (args.positional.length !== positionalCount) {
    throw new CliError("usage_error", 2, `Unexpected positional arguments. ${USAGE}`);
  }
}

async function readInputFile(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    throw new CliError("invalid_input", 2, `Cannot read file "${path}".`);
  }
}

function parseJsonFile(text: string, path: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new CliError("invalid_input", 2, `File "${path}" does not contain valid JSON.`);
  }
}

function modelClientFor(deps: CliDeps): ModelClient {
  try {
    return createModelClient(deps.env, {
      fetchFn: deps.fetchFn,
      now: deps.now,
      sleep: deps.sleep,
    });
  } catch (error) {
    if (error instanceof LlmConfigError) {
      throw new CliError("config_error", 2, error.message);
    }
    throw error;
  }
}

function asModelError(error: unknown): CliError {
  if (error instanceof CliError) {
    return error;
  }
  if (error instanceof LlmConfigError) {
    return new CliError("config_error", 2, error.message);
  }
  if (error instanceof z.ZodError) {
    return new CliError("model_error", 1, "Model output failed schema validation.");
  }
  const message = error instanceof Error ? error.message : "The model call failed.";
  return new CliError("model_error", 1, message);
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "charter";
}

async function runCharter(args: ParsedArgs, deps: CliDeps): Promise<unknown> {
  rejectExtra(args, ["text"], 0);
  const path = requireFlag(args, "text");
  const proposalText = await readInputFile(path);
  const client = modelClientFor(deps);
  let extracted: ExtractCharterOutput;
  try {
    extracted = parseExtractCharterOutput(await client.extractCharter({ proposalText }));
  } catch (error) {
    throw asModelError(error);
  }
  const charter = {
    id:
      slugify(extracted.client) !== "charter"
        ? slugify(extracted.client)
        : slugify(extracted.project),
    project: extracted.project,
    client: extracted.client,
    currency: extracted.currency,
    sourceText: proposalText,
    clauses: extracted.clauses.map((clause) => ({
      id: clause.id,
      kind: clause.kind,
      text: clause.text,
      sourceQuote: clause.source_quote,
      origin: clause.origin,
      verified: false,
    })),
    rateCard: {
      hourlyRate: extracted.rate_card.hourly_rate,
      items: extracted.rate_card.items,
    },
    // Extraction must not invent owner policy; the owner confirms in the UI.
    goodwill: { hoursPerMonth: 0, perItemCapHours: 0, autoReply: false },
    voice: { styleNotes: "", sample: "" },
    boundaryConfirmed: false,
  };
  const withMarks = { ...charter, clauses: verifyClauses(CharterSchema.parse(charter)) };
  return CharterSchema.parse(withMarks);
}

async function runClassify(args: ParsedArgs, deps: CliDeps): Promise<unknown> {
  rejectExtra(args, ["charter", "message"], 0);
  const charterPath = requireFlag(args, "charter");
  const message = requireFlag(args, "message");

  const charterResult = CharterSchema.safeParse(
    parseJsonFile(await readInputFile(charterPath), charterPath),
  );
  if (!charterResult.success) {
    throw new CliError("invalid_input", 2, `Charter file "${charterPath}" is not a valid charter.`);
  }
  const charter = charterResult.data;

  // The cap is enforced before any client is constructed or called.
  const messageResult = ClientMessageSchema.safeParse({ text: message });
  if (!messageResult.success) {
    throw new CliError("invalid_input", 2, "Message must be between 1 and 300 characters.");
  }

  const client = modelClientFor(deps);
  const digest = buildCharterDigest(charter);
  const rawSamples: unknown[] = [];
  let failures = 0;
  let firstFailure: unknown;
  for (let sample = 0; sample < CONFIG.k; sample += 1) {
    try {
      // Sequential: the RPM limiter serializes anyway, and sample order
      // drives tally tie-breaking. A failed sample is a discarded vote.
      rawSamples.push(
        await client.understandMessage({
          charterDigest: digest,
          recentThread: [],
          message: messageResult.data.text,
          sample,
        }),
      );
    } catch (error) {
      failures += 1;
      firstFailure ??= error;
      rawSamples.push(null);
    }
  }
  if (failures >= CONFIG.k) {
    throw asModelError(firstFailure);
  }

  const tallied = tallySamples(rawSamples);
  const asks = tallied.asks.map((talliedAsk, index) => {
    const input: DecideInputRecord = {
      id: `ask_${index + 1}`,
      messageId: "cli_message_1",
      text: talliedAsk.source.text,
      kind: talliedAsk.source.kind,
      votes: talliedAsk.votes,
      winningClass: talliedAsk.winningClass,
      confidence: talliedAsk.confidence,
      manipulation: tallied.manipulation,
      citedQuotes: talliedAsk.source.cited_quotes,
      rateCardItems: talliedAsk.source.rate_card_items,
      hoursGuess: talliedAsk.source.hours_guess,
      insufficientSamples: tallied.insufficientSamples,
    };
    return decide(input, charter, { hoursGiven: 0 }).ask;
  });
  return asks;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function goodwillGivenFrom(record: Record<string, unknown>, nested?: unknown): number {
  // Every present goodwill-given source is validated the same way: a
  // present-but-invalid value is malformed input (exit 2), never silently
  // coerced to 0, and a negative value must not inflate the remaining
  // budget in decide(). Absent sources default to 0 below.
  const candidates: unknown[] = [];
  if (record.goodwillHoursGiven !== undefined) {
    candidates.push(record.goodwillHoursGiven);
  }
  if (isRecord(record.goodwill) && record.goodwill.hoursGiven !== undefined) {
    candidates.push(record.goodwill.hoursGiven);
  }
  // LedgerSchema names this field goodwillHoursGiven (src/core/schemas.ts).
  if (isRecord(record.ledger) && record.ledger.goodwillHoursGiven !== undefined) {
    candidates.push(record.ledger.goodwillHoursGiven);
  }
  if (isRecord(nested)) {
    if (nested.goodwillHoursGiven !== undefined) {
      candidates.push(nested.goodwillHoursGiven);
    }
    if (isRecord(nested.goodwill) && nested.goodwill.hoursGiven !== undefined) {
      candidates.push(nested.goodwill.hoursGiven);
    }
    if (isRecord(nested.ledger) && nested.ledger.goodwillHoursGiven !== undefined) {
      candidates.push(nested.ledger.goodwillHoursGiven);
    }
  }
  for (const candidate of candidates) {
    if (typeof candidate !== "number" || !Number.isFinite(candidate) || candidate < 0) {
      throw new CliError(
        "invalid_input",
        2,
        "Goodwill given must be a finite number greater than or equal to 0.",
      );
    }
  }
  return candidates.length > 0 ? (candidates[0] as number) : 0;
}

function deriveDecideInput(ask: Record<string, unknown>) {
  const winningClass = ask.class === "goodwill-eligible" ? "quote" : ask.class;
  const clauses = Array.isArray(ask.clauses) ? ask.clauses : [];
  const citedQuotes = clauses.map((clause) =>
    isRecord(clause) && typeof clause.quote === "string" ? clause.quote : "",
  );
  const estimate = isRecord(ask.estimate) ? ask.estimate : null;
  const items = estimate !== null && Array.isArray(estimate.items) ? estimate.items : [];
  const rateCardItems = items.map((item) =>
    isRecord(item) && typeof item.name === "string" ? item.name : "",
  );
  const votes = Array.isArray(ask.votes) ? ask.votes : [];
  // priceEstimate applies hoursGuess per model-basis item, so it must be the
  // first such item's hours, never the estimate total (which would be
  // multiplied per item and flip the recomputed decision).
  const firstModelItem = items.find(
    (item) => isRecord(item) && item.basis === "model" && typeof item.hours === "number",
  );
  return {
    id: ask.id,
    messageId: ask.messageId,
    text: ask.text,
    kind: ask.kind,
    votes,
    winningClass,
    confidence: ask.confidence,
    manipulation: ask.manipulation,
    citedQuotes,
    rateCardItems,
    hoursGuess: isRecord(firstModelItem) ? (firstModelItem.hours as number) : null,
    insufficientSamples: votes.length < 2,
  };
}

async function runDecide(args: ParsedArgs): Promise<unknown> {
  rejectExtra(args, [], 1);
  const path = args.positional[0] as string;
  let parsed = parseJsonFile(await readInputFile(path), path);
  // A one-element array is treated as its single record (e.g. a saved
  // classify output element).
  if (Array.isArray(parsed) && parsed.length === 1 && isRecord(parsed[0])) {
    parsed = parsed[0];
  }
  if (!isRecord(parsed)) {
    throw new CliError("invalid_input", 2, `File "${path}" must contain a JSON object.`);
  }

  // Validate (and resolve) goodwill given before any replay shortcut:
  // a present-but-invalid value is malformed input on every path, even
  // one that returns a recorded decision without recomputing.
  const goodwillGiven = goodwillGivenFrom(
    parsed,
    isRecord(parsed.input) ? parsed.input : undefined,
  );

  // A recorded Ask record: either the top level itself or { ask, ... }.
  const askRecord: Record<string, unknown> | undefined = isRecord(parsed.ask)
    ? parsed.ask
    : "class" in parsed && "votes" in parsed
      ? parsed
      : undefined;

  const charterResult = CharterSchema.safeParse(parsed.charter);
  if (!charterResult.success) {
    // With no charter to recompute against, a recorded ask can only be
    // replayed as its recorded decision. A charter that is present but
    // invalid is an input error, never silently ignored.
    if (parsed.charter === undefined && askRecord !== undefined) {
      const recorded = DecisionSchema.safeParse(askRecord.decision ?? parsed.decision);
      if (recorded.success) {
        return recorded.data;
      }
    }
    throw new CliError("invalid_input", 2, "Decide input is missing a valid charter.");
  }
  const charter = charterResult.data;

  if (askRecord !== undefined) {
    // A recorded Ask already carries the decision made with the full ledger
    // state (among other things, goodwill already spent). Deriving a
    // DecideInput from it is lossy and can flip that decision, so replay
    // the validated recorded decision instead of recomputing.
    const recorded = DecisionSchema.safeParse(askRecord.decision ?? parsed.decision);
    if (recorded.success) {
      return recorded.data;
    }
  }

  let rawInput: unknown;
  if (isRecord(parsed.input)) {
    // Canonical: { input: DecideInput, charter, goodwillHoursGiven? }
    rawInput = parsed.input;
  } else if (askRecord !== undefined) {
    // A recorded Ask plus charter: derive the DecideInput from the record
    // and recompute. Checked before the flat shape, which an Ask record
    // would otherwise shadow via its shared votes/confidence fields.
    rawInput = deriveDecideInput(askRecord);
  } else if ("winningClass" in parsed) {
    // Flat: DecideInput fields at top level beside charter.
    rawInput = parsed;
  } else {
    rawInput = parsed;
  }

  const inputResult = DecideInputSchema.safeParse(rawInput);
  if (!inputResult.success) {
    throw new CliError("invalid_input", 2, "Decide input is not a valid DecideInput.");
  }
  // decide() is pure: no model client is constructed on this path, so no
  // network or database access can occur.
  return decide(inputResult.data, charter, { hoursGiven: goodwillGiven }).decision;
}

async function runEvalCommand(args: ParsedArgs, deps: CliDeps): Promise<unknown> {
  // The bare positional split is an alias only when --split is absent; a
  // positional beside the flag is junk, never silently ignored.
  rejectExtra(args, ["split"], args.flags.has("split") ? 0 : args.positional.length);
  if (args.positional.length > 1) {
    throw new CliError("usage_error", 2, `Unexpected positional arguments. ${USAGE}`);
  }
  const rawSplit = args.flags.get("split") ?? args.positional[0] ?? "heldout";
  if (rawSplit !== "tuning" && rawSplit !== "heldout") {
    throw new CliError("usage_error", 2, `--split must be "tuning" or "heldout". ${USAGE}`);
  }
  return runEval(
    {
      env: deps.env,
      fetchFn: deps.fetchFn,
      now: deps.now,
      sleep: deps.sleep,
      cwd: deps.cwd ?? process.cwd(),
    },
    rawSplit,
  );
}

async function runScoreCommand(args: ParsedArgs, deps: CliDeps): Promise<unknown> {
  rejectExtra(args, [], args.positional.length);
  if (args.positional.length > 1) {
    throw new CliError("usage_error", 2, `Unexpected positional arguments. ${USAGE}`);
  }
  return runScore({ cwd: deps.cwd ?? process.cwd() }, args.positional[0]);
}

export async function runCli(argv: string[], deps: CliDeps): Promise<number> {
  try {
    const args = parseArgs(argv);
    if (
      args.command === undefined ||
      args.command === "--help" ||
      args.command === "-h" ||
      args.command === "help"
    ) {
      if (args.command === undefined) {
        throw new CliError("usage_error", 2, USAGE);
      }
      deps.stdout(`${JSON.stringify(HELP, null, 2)}\n`);
      return 0;
    }
    let output: unknown;
    switch (args.command) {
      case "charter":
        output = await runCharter(args, deps);
        break;
      case "classify":
        output = await runClassify(args, deps);
        break;
      case "decide":
        output = await runDecide(args);
        break;
      case "eval":
        output = await runEvalCommand(args, deps);
        break;
      case "score":
        output = await runScoreCommand(args, deps);
        break;
      default:
        throw new CliError("usage_error", 2, `Unknown command "${args.command}". ${USAGE}`);
    }
    deps.stdout(`${JSON.stringify(output, null, 2)}\n`);
    return 0;
  } catch (error) {
    const cliError =
      error instanceof CliError
        ? error
        : error instanceof EvalUsageError
          ? new CliError(error.code, error.exitCode, error.message)
          : asModelError(error);
    deps.stderr(
      `${JSON.stringify({ error: { code: cliError.code, message: cliError.message } })}\n`,
    );
    return cliError.exitCode;
  }
}

// realpath matters here: `npx proviso` executes the bin through a symlink,
// so argv[1] (the link) and import.meta.url (the target) differ until resolved.
function isMainEntry(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) {
    return false;
  }
  const target = fileURLToPath(import.meta.url);
  try {
    return realpathSync(entry) === realpathSync(target);
  } catch {
    return entry === target;
  }
}

const isMainModule = isMainEntry();

if (isMainModule) {
  process.exitCode = await runCli(process.argv.slice(2), {
    env: process.env,
    stdout: (chunk) => process.stdout.write(chunk),
    stderr: (chunk) => process.stderr.write(chunk),
  });
}
