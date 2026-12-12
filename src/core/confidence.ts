import { CONFIG, type Config } from "./config.ts";
import {
  type Manipulation,
  type ModelClass,
  type UnderstandAsk,
  type UnderstandMessageOutput,
  UnderstandMessageOutputSchema,
} from "./schemas.ts";

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

// Plurality wins; ties go to the class whose first appearance is earliest.
// Empty votes have no winner, reported as ambiguous with confidence 0.
export function pluralityClass(
  votes: ModelClass[],
  k: number,
): { winner: ModelClass; confidence: number } {
  if (votes.length === 0 || !(k > 0)) {
    return { winner: "ambiguous", confidence: 0 };
  }
  const counts = new Map<ModelClass, number>();
  for (const vote of votes) {
    counts.set(vote, (counts.get(vote) ?? 0) + 1);
  }
  // Map iteration preserves first-appearance order, so a strict-greater scan
  // over insertion order keeps the earliest class on ties.
  let best: ModelClass = votes[0];
  let bestCount = -1;
  for (const [cls, count] of counts) {
    if (count > bestCount) {
      best = cls;
      bestCount = count;
    }
  }
  return { winner: best, confidence: round2(bestCount / k) };
}

export interface TallyAsk {
  source: UnderstandAsk;
  votes: ModelClass[];
  winningClass: ModelClass;
  confidence: number;
}

export interface TallyResult {
  asks: TallyAsk[];
  manipulation: Manipulation;
  validCount: number;
  insufficientSamples: boolean;
  winningAskCount: number | null;
}

function readManipulation(rawSamples: unknown[]): Manipulation {
  let suspected = false;
  let reason: string | null = null;
  const targets: string[] = [];
  for (const raw of rawSamples) {
    if (raw === null || typeof raw !== "object") {
      continue;
    }
    const manipulation = (raw as { manipulation?: unknown }).manipulation;
    if (manipulation === null || typeof manipulation !== "object") {
      continue;
    }
    const record = manipulation as { suspected?: unknown; reason?: unknown; targets?: unknown };
    if (record.suspected !== true) {
      continue;
    }
    suspected = true;
    if (reason === null && typeof record.reason === "string" && record.reason.length > 0) {
      reason = record.reason;
    }
    if (Array.isArray(record.targets)) {
      for (const target of record.targets) {
        if (typeof target === "string" && !targets.includes(target)) {
          targets.push(target);
        }
      }
    }
  }
  return { suspected, reason, targets };
}

// Samples are validated here and invalid ones discarded, never thrown on.
// Segmentation picks the most common ask count (tie: earliest first
// occurrence); abstaining and invalid samples count against the denominator k.
export function tallySamples(rawSamples: unknown[], config: Config = CONFIG): TallyResult {
  const manipulation = readManipulation(rawSamples);
  const valid: UnderstandMessageOutput[] = [];
  for (const raw of rawSamples) {
    const parsed = UnderstandMessageOutputSchema.safeParse(raw);
    if (parsed.success) {
      valid.push(parsed.data);
    }
  }
  const validCount = valid.length;
  const insufficientSamples = validCount < 2;
  if (validCount === 0) {
    return { asks: [], manipulation, validCount, insufficientSamples, winningAskCount: null };
  }

  const countsByAskCount = new Map<number, number>();
  for (const sample of valid) {
    countsByAskCount.set(sample.asks.length, (countsByAskCount.get(sample.asks.length) ?? 0) + 1);
  }
  let winningAskCount = 0;
  let winningFrequency = -1;
  for (const [count, frequency] of countsByAskCount) {
    if (frequency > winningFrequency) {
      winningAskCount = count;
      winningFrequency = frequency;
    }
  }

  const winningSamples = valid.filter((sample) => sample.asks.length === winningAskCount);
  const asks: TallyAsk[] = [];
  for (let index = 0; index < winningAskCount; index += 1) {
    const firstWinning = winningSamples[0] as UnderstandMessageOutput;
    const source = firstWinning.asks[index] as UnderstandAsk;
    const votes = winningSamples.map(
      (sample) => (sample.asks[index] as UnderstandAsk).classification,
    );
    const { winner, confidence } = pluralityClass(votes, config.k);
    asks.push({ source, votes, winningClass: winner, confidence });
  }

  return { asks, manipulation, validCount, insufficientSamples, winningAskCount };
}
