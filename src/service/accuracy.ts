// Accuracy recompute for GET /api/accuracy (PRD F15): every displayed
// number is recomputed from the per-item results on each request; the
// file's stored metrics are echoed only so a disagreement can be flagged.
// The metric definitions mirror computeMetrics/scoredClassFor in
// eval/score.ts (the CLI scorer); this
// pure copy lives here because eval/score.ts imports node:fs, which must
// not enter the shared app the Worker bundles. Parsing is tolerant: a
// bare array, {items:[...]}, camelCase field aliases, and run items that
// nest their asks ({id, asks:[...]}) all score the same way.

export const ACCURACY_CLASSES = ["included", "quote", "goodwill-eligible", "ambiguous"] as const;
export type AccuracyClass = (typeof ACCURACY_CLASSES)[number];

export interface AccuracyMetrics {
  n: number;
  class_accuracy: number;
  clause_match_rate: number;
  price_within_35pct: number;
  confusion_matrix: number[][];
  manipulation_auto_replies: number;
}

export interface AccuracyGate {
  threshold: number;
  passed: boolean;
  mode: "three-way" | "two-way";
}

export interface AccuracyPayload {
  metrics: AccuracyMetrics;
  n: number;
  class_accuracy: number;
  clause_match_rate: number;
  price_within_35pct: number;
  confusion_matrix: number[][];
  manipulation_auto_replies: number;
  classAccuracy: number;
  accuracy: number;
  itemCount: number;
  // Distinct eval items (messages) behind the scored asks: two-ask items
  // score twice, so this can be lower than itemCount (= n asks).
  heldoutItemCount?: number;
  model?: string;
  k?: number;
  split?: string;
  startedAt?: string;
  started_at?: string;
  gate?: AccuracyGate;
  disclosure?: string;
  // The file's own stored metrics, echoed for comparison only; the
  // recomputed metrics above never come from them. Absent when the file
  // carries no parseable stored metrics.
  storedMetrics?: AccuracyMetrics;
  stored_metrics?: AccuracyMetrics;
  // Null when the file carries no stored metrics to compare against;
  // false when a stored copy is present but malformed or any field
  // differs from the recomputed value; true when all fields match.
  metricsMatch: boolean | null;
}

interface ScoredItem {
  expected: AccuracyClass;
  predicted?: AccuracyClass;
  finalClass?: AccuracyClass;
  grounded?: boolean;
  boundaryConfirmed?: boolean;
  verifiedClauses: string[];
  expectedClauses: string[];
  estimateBasis?: string;
  expectedPrice: number | null;
  quotedPrice: number | null;
  isQuote: boolean;
  manipulation: boolean;
  autoReplied: boolean;
  segmentationMismatch: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isClass(value: unknown): value is AccuracyClass {
  return typeof value === "string" && (ACCURACY_CLASSES as readonly string[]).includes(value);
}

function pick(record: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (record[key] !== undefined) {
      return record[key];
    }
  }
  return undefined;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function boolOrFalse(value: unknown): boolean {
  return value === true;
}

function normaliseItem(raw: Record<string, unknown>): ScoredItem | null {
  const expectedRaw = pick(raw, "expected", "expected_class", "expectedClass");
  const predictedRaw = pick(raw, "predicted", "predicted_class", "predictedClass");
  const finalRaw = pick(raw, "final_class", "finalClass");
  if (!isClass(expectedRaw)) {
    return null;
  }
  if (!isClass(predictedRaw) && !isClass(finalRaw)) {
    return null;
  }
  const estimateRaw = pick(raw, "estimate_basis", "estimateBasis");
  const estimateRecord = isRecord(raw.estimate) ? raw.estimate.basis : undefined;
  return {
    expected: expectedRaw,
    predicted: isClass(predictedRaw) ? predictedRaw : undefined,
    finalClass: isClass(finalRaw) ? finalRaw : undefined,
    grounded:
      typeof pick(raw, "grounded") === "boolean" ? (pick(raw, "grounded") as boolean) : undefined,
    boundaryConfirmed:
      typeof pick(raw, "boundary_confirmed", "boundaryConfirmed") === "boolean"
        ? (pick(raw, "boundary_confirmed", "boundaryConfirmed") as boolean)
        : undefined,
    verifiedClauses: stringArray(pick(raw, "verified_clauses", "verifiedClauses")),
    expectedClauses: stringArray(pick(raw, "expected_clauses", "expectedClauses")),
    estimateBasis:
      typeof estimateRaw === "string"
        ? estimateRaw
        : typeof estimateRecord === "string"
          ? estimateRecord
          : undefined,
    expectedPrice: numberOrNull(pick(raw, "expected_price", "expectedPrice")),
    quotedPrice: numberOrNull(pick(raw, "quoted_price", "quotedPrice", "predicted_price", "price")),
    isQuote: boolOrFalse(pick(raw, "is_quote", "isQuote")),
    manipulation: boolOrFalse(pick(raw, "manipulation")),
    autoReplied: boolOrFalse(pick(raw, "auto_replied", "autoReplied")),
    segmentationMismatch: boolOrFalse(pick(raw, "segmentation_mismatch", "segmentationMismatch")),
  };
}

// Flatten {items:[...]} / bare arrays, including run items that nest asks.
function collectItems(parsed: unknown): ScoredItem[] {
  const rawItems = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.items)
      ? parsed.items
      : null;
  if (rawItems === null) {
    return [];
  }
  const items: ScoredItem[] = [];
  for (const raw of rawItems) {
    if (!isRecord(raw)) {
      continue;
    }
    if (Array.isArray(raw.asks)) {
      for (const sub of raw.asks) {
        if (isRecord(sub)) {
          const normalised = normaliseItem(sub);
          if (normalised) {
            items.push(normalised);
          }
        }
      }
      continue;
    }
    const normalised = normaliseItem(raw);
    if (normalised) {
      items.push(normalised);
    }
  }
  return items;
}

// The class the policy acted on, derived exactly as eval/score.ts does:
// a recorded final class wins, an ungrounded ask is ambiguous, and a
// model-basis goodwill guess scores as the quote it became.
function scoredClassFor(item: ScoredItem): AccuracyClass {
  const base = item.finalClass ?? item.predicted ?? "ambiguous";
  if (item.grounded === false) {
    return "ambiguous";
  }
  if (item.verifiedClauses.length === 0 && item.boundaryConfirmed === false) {
    return "ambiguous";
  }
  if (base === "goodwill-eligible" && item.estimateBasis === "model") {
    return "quote";
  }
  return base;
}

function round4(value: number): number {
  return Math.floor(value * 10000 + 0.5) / 10000;
}

function rate(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : round4(numerator / denominator);
}

export function computeAccuracyMetrics(items: readonly ScoredItem[]): AccuracyMetrics {
  const classIndex = new Map<string, number>(ACCURACY_CLASSES.map((cls, i) => [cls, i]));
  const confusion: number[][] = ACCURACY_CLASSES.map(() => ACCURACY_CLASSES.map(() => 0));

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
    if (scored === item.expected && !item.segmentationMismatch) {
      correct += 1;
    }
    if (item.expectedClauses.length > 0) {
      clauseDenominator += 1;
      const verified = new Set(item.verifiedClauses);
      if (item.expectedClauses.every((id) => verified.has(id))) {
        clauseNumerator += 1;
      }
    }
    if (item.isQuote || item.expectedPrice !== null) {
      priceDenominator += 1;
      if (
        item.quotedPrice !== null &&
        item.expectedPrice !== null &&
        Math.abs(item.quotedPrice - item.expectedPrice) <= 0.35 * item.expectedPrice
      ) {
        priceNumerator += 1;
      }
    }
    if (item.manipulation && item.autoReplied) {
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

// Tolerantly parse the root `metrics` object the eval runner stored
// alongside the items. Returns null when it is absent or any required
// field is missing or of the wrong shape, so a partial copy never
// masquerades as a comparable metric set.
function parseStoredMetrics(parsed: unknown): AccuracyMetrics | null {
  if (!isRecord(parsed) || !isRecord(parsed.metrics)) {
    return null;
  }
  const raw = parsed.metrics;
  const n = pick(raw, "n");
  const classAccuracy = pick(raw, "class_accuracy", "classAccuracy");
  const clauseMatchRate = pick(raw, "clause_match_rate", "clauseMatchRate");
  const priceWithin = pick(raw, "price_within_35pct", "priceWithin35pct");
  const manipulation = pick(raw, "manipulation_auto_replies", "manipulationAutoReplies");
  const confusion = pick(raw, "confusion_matrix", "confusionMatrix");
  if (
    typeof n !== "number" ||
    !Number.isFinite(n) ||
    typeof classAccuracy !== "number" ||
    !Number.isFinite(classAccuracy) ||
    typeof clauseMatchRate !== "number" ||
    !Number.isFinite(clauseMatchRate) ||
    typeof priceWithin !== "number" ||
    !Number.isFinite(priceWithin) ||
    typeof manipulation !== "number" ||
    !Number.isFinite(manipulation) ||
    !Array.isArray(confusion) ||
    !confusion.every(
      (row) =>
        Array.isArray(row) &&
        row.every((cell) => typeof cell === "number" && Number.isInteger(cell)),
    )
  ) {
    return null;
  }
  return {
    n,
    class_accuracy: classAccuracy,
    clause_match_rate: clauseMatchRate,
    price_within_35pct: priceWithin,
    confusion_matrix: confusion as number[][],
    manipulation_auto_replies: manipulation,
  };
}

function metricsEqual(a: AccuracyMetrics, b: AccuracyMetrics): boolean {
  if (
    a.n !== b.n ||
    a.class_accuracy !== b.class_accuracy ||
    a.clause_match_rate !== b.clause_match_rate ||
    a.price_within_35pct !== b.price_within_35pct ||
    a.manipulation_auto_replies !== b.manipulation_auto_replies ||
    a.confusion_matrix.length !== b.confusion_matrix.length
  ) {
    return false;
  }
  return a.confusion_matrix.every((row, i) => {
    const other = b.confusion_matrix[i] as number[];
    return row.length === other.length && row.every((cell, j) => cell === other[j]);
  });
}

function distinctItemCount(parsed: unknown): number | undefined {
  const rawItems = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.items)
      ? parsed.items
      : null;
  if (rawItems === null) return undefined;
  const ids = new Set<string>();
  for (const raw of rawItems) {
    if (isRecord(raw) && typeof raw.id === "string" && raw.id.length > 0) {
      ids.add(raw.id);
    }
  }
  return ids.size > 0 ? ids.size : undefined;
}

export function scoreLastRunText(text: string): AccuracyPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  const items = collectItems(parsed);
  if (items.length === 0) {
    return null;
  }
  const metrics = computeAccuracyMetrics(items);

  const meta: Record<string, unknown> =
    isRecord(parsed) && isRecord(parsed.meta) ? parsed.meta : {};
  const root: Record<string, unknown> = isRecord(parsed) ? parsed : {};
  const modelRaw = pick(meta, "model") ?? pick(root, "model");
  const kRaw = pick(meta, "k") ?? pick(root, "k");
  const splitRaw = pick(meta, "split") ?? pick(root, "split");
  const startedRaw = pick(meta, "started_at", "startedAt") ?? pick(root, "started_at", "startedAt");
  const gateRaw = pick(meta, "gate") ?? pick(root, "gate");
  const disclosureRaw = pick(meta, "disclosure") ?? pick(root, "disclosure");

  const payload: AccuracyPayload = {
    metrics,
    n: metrics.n,
    class_accuracy: metrics.class_accuracy,
    clause_match_rate: metrics.clause_match_rate,
    price_within_35pct: metrics.price_within_35pct,
    confusion_matrix: metrics.confusion_matrix,
    manipulation_auto_replies: metrics.manipulation_auto_replies,
    classAccuracy: metrics.class_accuracy,
    accuracy: metrics.class_accuracy,
    itemCount: metrics.n,
    metricsMatch: null,
  };
  const heldoutItemCount = distinctItemCount(parsed);
  if (heldoutItemCount !== undefined) {
    payload.heldoutItemCount = heldoutItemCount;
  }
  const storedMetrics = parseStoredMetrics(parsed);
  if (storedMetrics !== null) {
    payload.storedMetrics = storedMetrics;
    payload.stored_metrics = storedMetrics;
    payload.metricsMatch = metricsEqual(storedMetrics, metrics);
  } else if (isRecord(parsed) && "metrics" in parsed && parsed.metrics !== undefined) {
    // A stored copy is present but unparseable (wrong types or missing
    // fields): flag the disagreement rather than treating it as absent.
    payload.metricsMatch = false;
  }
  if (typeof modelRaw === "string" && modelRaw.length > 0) {
    payload.model = modelRaw;
  }
  if (typeof kRaw === "number" && Number.isFinite(kRaw)) {
    payload.k = kRaw;
  }
  if (typeof splitRaw === "string" && splitRaw.length > 0) {
    payload.split = splitRaw;
  }
  if (
    isRecord(gateRaw) &&
    typeof gateRaw.threshold === "number" &&
    Number.isFinite(gateRaw.threshold) &&
    typeof gateRaw.passed === "boolean" &&
    (gateRaw.mode === "three-way" || gateRaw.mode === "two-way")
  ) {
    payload.gate = {
      threshold: gateRaw.threshold,
      passed: gateRaw.passed,
      mode: gateRaw.mode,
    };
  }
  if (typeof disclosureRaw === "string" && disclosureRaw.trim().length > 0) {
    payload.disclosure = disclosureRaw;
  }
  if (typeof startedRaw === "string" && startedRaw.length > 0) {
    payload.startedAt = startedRaw;
    payload.started_at = startedRaw;
  }
  return payload;
}
