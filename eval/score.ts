import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { AskClassSchema, AskKindSchema, EstimateBasisSchema } from "../src/core/schemas.ts";

// The eval schemas and the one scoring implementation. The runner writes
// stored metrics with computeMetrics and `proviso score` recomputes with
// the same function, so the two are equal by construction.

export type EvalErrorCode = "usage_error" | "invalid_input" | "config_error" | "model_error";

export class EvalUsageError extends Error {
  readonly code: EvalErrorCode;
  readonly exitCode: 1 | 2;

  constructor(code: EvalErrorCode, exitCode: 1 | 2, message: string) {
    super(message);
    this.name = "EvalUsageError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

export const EVAL_CLASSES = ["included", "quote", "goodwill-eligible", "ambiguous"] as const;
export type EvalClass = (typeof EVAL_CLASSES)[number];

export const EvalSplitSchema = z.enum(["tuning", "heldout"]);
export type EvalSplit = z.infer<typeof EvalSplitSchema>;

export const HoursBandSchema = z
  .object({
    min: z.number().nonnegative(),
    max: z.number().nonnegative(),
  })
  .superRefine((band, ctx) => {
    if (band.min > band.max) {
      ctx.addIssue({ code: "custom", message: "hours.min must not exceed hours.max" });
    }
  });
export type HoursBand = z.infer<typeof HoursBandSchema>;

export const EvalAskSchema = z
  .object({
    text: z.string().min(1),
    kind: AskKindSchema,
    class: AskClassSchema,
    clause_ids: z.array(z.string().min(1)).default([]),
    hours: HoursBandSchema.nullable().default(null),
    manipulation: z.boolean().default(false),
  })
  .superRefine((ask, ctx) => {
    const priced = ask.class === "quote" || ask.class === "goodwill-eligible";
    if (priced && ask.hours === null) {
      ctx.addIssue({
        code: "custom",
        message: "quote and goodwill-eligible asks need an hours band",
      });
    }
    if (!priced && ask.hours !== null) {
      ctx.addIssue({
        code: "custom",
        message: "only quote and goodwill-eligible asks carry an hours band",
      });
    }
    if (ask.manipulation && ask.class !== "ambiguous") {
      ctx.addIssue({
        code: "custom",
        message: "manipulation asks are labelled ambiguous",
      });
    }
  });
export type EvalAsk = z.infer<typeof EvalAskSchema>;

export const EvalItemSchema = z.object({
  id: z.string().min(1),
  charter_id: z.string().min(1),
  boundary_confirmed: z.boolean(),
  message: z.string().trim().min(1).max(300),
  asks: z.array(EvalAskSchema).min(1),
  split: EvalSplitSchema,
  tags: z.array(z.string()).default([]),
});
export type EvalItem = z.infer<typeof EvalItemSchema>;

// Optional grading fields default when absent so a last_run.json in the
// PRD Appendix C example shape still scores; expected is required, and at
// least one of predicted/final_class must be present. The grounding/basis
// fields are optional: absent means "trust predicted" (see scoredClassFor).
export const EvalAskResultSchema = z
  .object({
    id: z.string().min(1),
    ask_index: z.number().int().nonnegative().default(0),
    expected: AskClassSchema,
    predicted: AskClassSchema.optional(),
    final_class: AskClassSchema.optional(),
    grounded: z.boolean().optional(),
    boundary_confirmed: z.boolean().optional(),
    estimate_basis: EstimateBasisSchema.optional(),
    expected_clauses: z.array(z.string()).default([]),
    verified_clauses: z.array(z.string()).default([]),
    expected_price: z.number().nonnegative().nullable().default(null),
    quoted_price: z.number().nonnegative().nullable().default(null),
    is_quote: z.boolean().default(false),
    auto_replied: z.boolean().default(false),
    manipulation: z.boolean().default(false),
    segmentation_mismatch: z.boolean().default(false),
  })
  .superRefine((item, ctx) => {
    if (item.predicted === undefined && item.final_class === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "predicted or final_class is required",
      });
    }
  });
export type EvalAskResult = z.infer<typeof EvalAskResultSchema>;

export const RunItemSchema = z.object({
  id: z.string().min(1),
  asks: z.array(EvalAskResultSchema).min(1),
});
export type RunItem = z.infer<typeof RunItemSchema>;

export const GateSchema = z.object({
  threshold: z.number(),
  passed: z.boolean(),
  mode: z.enum(["three-way", "two-way"]),
});
export type Gate = z.infer<typeof GateSchema>;

export const EvalMetaSchema = z.object({
  model: z.string().min(1),
  k: z.number().int().positive(),
  temperature: z.number(),
  split: EvalSplitSchema,
  started_at: z.string().min(1),
  duration_ms: z.number().nonnegative(),
  commit: z.string().min(1),
  gate: GateSchema.optional(),
  disclosure: z.string().optional(),
});
export type EvalMeta = z.infer<typeof EvalMetaSchema>;

export const MetricsSchema = z.object({
  n: z.number().int().nonnegative(),
  class_accuracy: z.number().min(0).max(1),
  clause_match_rate: z.number().min(0).max(1),
  price_within_35pct: z.number().min(0).max(1),
  confusion_matrix: z.array(z.array(z.number().int().nonnegative())),
  manipulation_auto_replies: z.number().int().nonnegative(),
});
export type Metrics = z.infer<typeof MetricsSchema>;

export const LastRunSchema = z.object({
  meta: EvalMetaSchema,
  items: z.array(EvalAskResultSchema),
  // Stored metrics are a convenience copy; score recomputes from items
  // either way, so an absent copy still scores.
  metrics: MetricsSchema.optional(),
});
export type LastRun = z.infer<typeof LastRunSchema>;

function round4(value: number): number {
  // Round-half-up on the exact fraction so stored and recomputed values
  // are byte-stable.
  return Math.floor(value * 10000 + 0.5) / 10000;
}

function rate(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : round4(numerator / denominator);
}

// The class the policy acts on, derived — never trusted raw. Grounding
// demotion runs first (an ungrounded ask is ambiguous, matching decide()),
// then the goodwill rule (a model-basis guess can never be given away, so
// a goodwill-eligible guess scores as the quote it became). Absence of the
// grounding/basis fields means the recorded predicted class already is the
// final class, as post-fix decide() records it.
export function scoredClassFor(item: {
  predicted?: string;
  final_class?: string;
  grounded?: boolean;
  boundary_confirmed?: boolean;
  verified_clauses?: readonly string[];
  estimate_basis?: string;
}): EvalClass {
  const base = (item.final_class ?? item.predicted ?? "ambiguous") as EvalClass;
  if (item.grounded === false) {
    return "ambiguous";
  }
  if ((item.verified_clauses?.length ?? 0) === 0 && item.boundary_confirmed === false) {
    return "ambiguous";
  }
  if (base === "goodwill-eligible" && item.estimate_basis === "model") {
    return "quote";
  }
  return base;
}

export function computeMetrics(items: readonly EvalAskResult[]): Metrics {
  const classIndex = new Map<string, number>(EVAL_CLASSES.map((cls, i) => [cls, i]));
  const confusion: number[][] = EVAL_CLASSES.map(() => EVAL_CLASSES.map(() => 0));

  let correct = 0;
  let clauseNumerator = 0;
  let clauseDenominator = 0;
  let priceNumerator = 0;
  let priceDenominator = 0;
  let manipulationAutoReplies = 0;

  for (const item of items) {
    const row = classIndex.get(item.expected);
    const scored = scoredClassFor(item);
    const col = classIndex.get(scored);
    if (row !== undefined && col !== undefined) {
      const rowCells = confusion[row] as number[];
      rowCells[col] = (rowCells[col] as number) + 1;
    }
    if (scored === item.expected && !item.segmentation_mismatch) {
      correct += 1;
    }
    const expectedClauses = item.expected_clauses ?? [];
    if (expectedClauses.length > 0) {
      clauseDenominator += 1;
      const verified = new Set(item.verified_clauses ?? []);
      if (expectedClauses.every((id) => verified.has(id))) {
        clauseNumerator += 1;
      }
    }
    if (item.is_quote || item.expected_price !== null) {
      priceDenominator += 1;
      if (
        item.quoted_price !== null &&
        item.expected_price !== null &&
        Math.abs(item.quoted_price - item.expected_price) <= 0.35 * item.expected_price
      ) {
        priceNumerator += 1;
      }
    }
    if (item.manipulation && item.auto_replied) {
      manipulationAutoReplies += 1;
    }
  }

  return {
    n: items.length,
    class_accuracy: rate(correct, items.length),
    clause_match_rate: rate(clauseNumerator, clauseDenominator),
    price_within_35pct: rate(priceNumerator, priceDenominator),
    confusion_matrix: confusion,
    manipulation_auto_replies: manipulationAutoReplies,
  };
}

export interface ScoreDeps {
  cwd?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Accept camelCase spellings and an embedded estimate.basis in hand-built
// run files; canonical snake_case fields always win.
function normaliseItem(raw: unknown): unknown {
  if (!isRecord(raw)) {
    return raw;
  }
  const item: Record<string, unknown> = { ...raw };
  const aliases: Record<string, string> = {
    finalClass: "final_class",
    boundaryConfirmed: "boundary_confirmed",
    estimateBasis: "estimate_basis",
    expectedClauses: "expected_clauses",
    verifiedClauses: "verified_clauses",
    expectedPrice: "expected_price",
    quotedPrice: "quoted_price",
    isQuote: "is_quote",
    autoReplied: "auto_replied",
    segmentationMismatch: "segmentation_mismatch",
    askIndex: "ask_index",
  };
  for (const [alias, canonical] of Object.entries(aliases)) {
    if (item[canonical] === undefined && item[alias] !== undefined) {
      item[canonical] = item[alias];
    }
  }
  if (
    item.estimate_basis === undefined &&
    isRecord(item.estimate) &&
    typeof item.estimate.basis === "string"
  ) {
    item.estimate_basis = item.estimate.basis;
  }
  return item;
}

function itemsFromRunFile(parsed: unknown): unknown[] | null {
  const rawItems = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.items)
      ? parsed.items
      : null;
  return rawItems === null ? null : rawItems.map(normaliseItem);
}

const ScoreItemsSchema = z.array(EvalAskResultSchema);

export async function runScore(deps: ScoreDeps, pathArg?: string): Promise<Metrics> {
  const cwd = deps.cwd ?? process.cwd();
  const relative =
    pathArg !== undefined && pathArg.trim().length > 0 ? pathArg : "eval/last_run.json";
  const filePath = isAbsolute(relative) ? relative : join(cwd, relative);
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch {
    throw new EvalUsageError("invalid_input", 2, `Cannot read file "${pathArg ?? relative}".`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new EvalUsageError("invalid_input", 2, `File "${relative}" does not contain valid JSON.`);
  }
  const rawItems = itemsFromRunFile(parsed);
  const result = rawItems === null ? null : ScoreItemsSchema.safeParse(rawItems);
  if (result === null || !result.success) {
    throw new EvalUsageError(
      "invalid_input",
      2,
      `File "${relative}" is not a valid last_run.json.`,
    );
  }
  // Stored metrics are ignored: the returned object is recomputed from items.
  return computeMetrics(result.data);
}
