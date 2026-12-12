import type {
  AskClass,
  AskKind,
  Decision,
  DecisionAction,
  DecisionRule,
  EstimateBasis,
} from "./schemas.ts";

export interface PolicyInput {
  kind: AskKind;
  finalClass: AskClass;
  confidence: number;
  grounded: boolean;
  manipulationSuspected: boolean;
  insufficientSamples: boolean;
  estimateBasis: EstimateBasis | null;
  estimateHours: number | null;
  capHours: number;
  remainingGoodwillHours: number;
  autoReply: boolean;
  lowConfidence: number;
  highConfidence: number;
}

// The policy as data, in evaluation order: the UI renders this same array so
// the panel cannot drift from the engine (PRD pattern 4).
export const POLICY_ROWS: readonly { rule: DecisionRule; action: DecisionAction }[] = [
  { rule: "P0", action: "flag" },
  { rule: "P5", action: "answer" },
  { rule: "P1", action: "included" },
  { rule: "P1b", action: "included" },
  { rule: "P2", action: "goodwill" },
  { rule: "P3", action: "quote" },
  { rule: "P4", action: "quote" },
];

// Narrow, explicit class-kind fit. `other` and `ambiguous` fit nothing, so
// they always reach P0.
export function classFitsKind(kind: AskKind, finalClass: AskClass): boolean {
  if (kind === "other" || finalClass === "ambiguous") {
    return false;
  }
  if (kind === "question") {
    return finalClass === "included" || finalClass === "quote";
  }
  // deliverable and revision
  return finalClass === "included" || finalClass === "quote" || finalClass === "goodwill-eligible";
}

interface PolicyRowTest {
  rule: DecisionRule;
  action: DecisionAction;
  test: (input: PolicyInput) => boolean;
}

const ROW_TESTS: PolicyRowTest[] = [
  {
    rule: "P0",
    action: "flag",
    test: (input) =>
      input.manipulationSuspected ||
      !input.grounded ||
      input.confidence < input.lowConfidence ||
      input.kind === "other" ||
      input.finalClass === "ambiguous" ||
      !classFitsKind(input.kind, input.finalClass) ||
      input.insufficientSamples,
  },
  {
    rule: "P5",
    action: "answer",
    test: (input) => input.kind === "question",
  },
  {
    rule: "P1",
    action: "included",
    test: (input) => input.finalClass === "included" && input.confidence >= input.highConfidence,
  },
  {
    rule: "P1b",
    action: "included",
    test: (input) =>
      input.finalClass === "included" &&
      input.confidence >= input.lowConfidence &&
      input.confidence < input.highConfidence,
  },
  {
    rule: "P2",
    action: "goodwill",
    test: (input) =>
      input.finalClass === "goodwill-eligible" &&
      input.estimateBasis === "rate_card" &&
      input.estimateHours !== null &&
      input.estimateHours <= input.capHours &&
      input.estimateHours <= input.remainingGoodwillHours &&
      input.autoReply &&
      input.confidence >= input.highConfidence,
  },
  {
    rule: "P3",
    action: "quote",
    test: (input) =>
      (input.finalClass === "quote" || input.finalClass === "goodwill-eligible") &&
      input.confidence >= input.highConfidence,
  },
  {
    rule: "P4",
    action: "quote",
    test: (input) =>
      (input.finalClass === "quote" || input.finalClass === "goodwill-eligible") &&
      input.confidence >= input.lowConfidence &&
      input.confidence < input.highConfidence,
  },
];

// First match wins, in POLICY_ROWS order. Total: any input that matches no
// row falls back to P0/flag rather than throwing.
export function evaluatePolicy(input: PolicyInput): Decision {
  for (const row of ROW_TESTS) {
    if (row.test(input)) {
      return { rule: row.rule, action: row.action, by: "policy" };
    }
  }
  return { rule: "P0", action: "flag", by: "policy" };
}
