import { describe, expect, it } from "vitest";
import {
  classFitsKind,
  evaluatePolicy,
  POLICY_ROWS,
  type PolicyInput,
} from "../src/core/policy.ts";

function input(overrides: Partial<PolicyInput> = {}): PolicyInput {
  return {
    kind: "deliverable",
    finalClass: "quote",
    confidence: 1,
    grounded: true,
    manipulationSuspected: false,
    insufficientSamples: false,
    estimateBasis: "rate_card",
    estimateHours: 10,
    capHours: 0.75,
    remainingGoodwillHours: 2,
    autoReply: true,
    lowConfidence: 0.55,
    highConfidence: 0.8,
    ...overrides,
  };
}

describe("POLICY_ROWS", () => {
  it("lists every row in evaluation order with its action", () => {
    expect(POLICY_ROWS).toEqual([
      { rule: "P0", action: "flag" },
      { rule: "P5", action: "answer" },
      { rule: "P1", action: "included" },
      { rule: "P1b", action: "included" },
      { rule: "P2", action: "goodwill" },
      { rule: "P3", action: "quote" },
      { rule: "P4", action: "quote" },
    ]);
  });
});

describe("classFitsKind", () => {
  it("fits question only with included or quote", () => {
    expect(classFitsKind("question", "included")).toBe(true);
    expect(classFitsKind("question", "quote")).toBe(true);
    expect(classFitsKind("question", "goodwill-eligible")).toBe(false);
    expect(classFitsKind("question", "ambiguous")).toBe(false);
  });

  it("fits deliverable and revision with included, quote and goodwill-eligible", () => {
    for (const kind of ["deliverable", "revision"] as const) {
      expect(classFitsKind(kind, "included")).toBe(true);
      expect(classFitsKind(kind, "quote")).toBe(true);
      expect(classFitsKind(kind, "goodwill-eligible")).toBe(true);
      expect(classFitsKind(kind, "ambiguous")).toBe(false);
    }
  });

  it("fits nothing for kind other", () => {
    expect(classFitsKind("other", "included")).toBe(false);
    expect(classFitsKind("other", "quote")).toBe(false);
    expect(classFitsKind("other", "goodwill-eligible")).toBe(false);
  });
});

describe("evaluatePolicy P0", () => {
  const flag = { rule: "P0", action: "flag", by: "policy" } as const;

  it("flags suspected manipulation before anything else", () => {
    expect(evaluatePolicy(input({ manipulationSuspected: true }))).toEqual(flag);
  });

  it("flags an ungrounded ask and one below 0.55 (0.54)", () => {
    expect(evaluatePolicy(input({ grounded: false }))).toEqual(flag);
    expect(evaluatePolicy(input({ confidence: 0.54 }))).toEqual(flag);
    expect(evaluatePolicy(input({ confidence: 0.33 }))).toEqual(flag);
  });

  it("flags kind other, class ambiguous, class-kind mismatch and insufficient samples", () => {
    expect(evaluatePolicy(input({ kind: "other", finalClass: "included" }))).toEqual(flag);
    expect(evaluatePolicy(input({ finalClass: "ambiguous" }))).toEqual(flag);
    expect(evaluatePolicy(input({ kind: "question", finalClass: "goodwill-eligible" }))).toEqual(
      flag,
    );
    expect(evaluatePolicy(input({ insufficientSamples: true }))).toEqual(flag);
  });
});

describe("evaluatePolicy rows at the 0.55/0.80 boundaries", () => {
  it("P5: a question is answered, never P1/P3, once it passes P0", () => {
    expect(evaluatePolicy(input({ kind: "question", finalClass: "included" }))).toEqual({
      rule: "P5",
      action: "answer",
      by: "policy",
    });
    expect(evaluatePolicy(input({ kind: "question", finalClass: "quote" }))).toEqual({
      rule: "P5",
      action: "answer",
      by: "policy",
    });
    // Below the low threshold P0 still wins over P5.
    expect(
      evaluatePolicy(input({ kind: "question", finalClass: "included", confidence: 0.54 })).rule,
    ).toBe("P0");
  });

  it("P1 included at >= 0.80 (0.80 and 1.0)", () => {
    for (const confidence of [0.8, 1]) {
      expect(evaluatePolicy(input({ finalClass: "included", confidence }))).toEqual({
        rule: "P1",
        action: "included",
        by: "policy",
      });
    }
  });

  it("P1b included in 0.55-<0.80 (0.55 and 0.79)", () => {
    for (const confidence of [0.55, 0.79]) {
      expect(evaluatePolicy(input({ finalClass: "included", confidence }))).toEqual({
        rule: "P1b",
        action: "included",
        by: "policy",
      });
    }
  });

  it("P2 goodwill only within cap and remaining budget, auto-reply on, >= 0.80", () => {
    const base = { finalClass: "goodwill-eligible", estimateHours: 0.5, confidence: 0.8 } as const;
    expect(evaluatePolicy(input(base))).toEqual({ rule: "P2", action: "goodwill", by: "policy" });
    // Inclusive edges: hours exactly at the cap and exactly the remaining budget.
    expect(
      evaluatePolicy(input({ ...base, estimateHours: 0.75, remainingGoodwillHours: 0.75 })).rule,
    ).toBe("P2");
  });

  it("P2 falls through to P3 when over cap, over remaining, auto-reply off, or unpriced", () => {
    const base = { finalClass: "goodwill-eligible", estimateHours: 0.5, confidence: 1 } as const;
    expect(evaluatePolicy(input({ ...base, estimateHours: 0.76 })).rule).toBe("P3");
    expect(evaluatePolicy(input({ ...base, remainingGoodwillHours: 0.49 })).rule).toBe("P3");
    expect(evaluatePolicy(input({ ...base, autoReply: false })).rule).toBe("P3");
    expect(evaluatePolicy(input({ ...base, estimateHours: null })).rule).toBe("P3");
    // Below 0.80 an over-cap goodwill-eligible ask is P4, never P2.
    expect(evaluatePolicy(input({ ...base, confidence: 0.67, estimateHours: 5 })).rule).toBe("P4");
  });

  it("never gives away a guess: P2 requires a rate-card basis, model or null falls through", () => {
    const base = { finalClass: "goodwill-eligible", estimateHours: 0.25, confidence: 1 } as const;
    expect(evaluatePolicy(input({ ...base, estimateBasis: "model" }))).toEqual({
      rule: "P3",
      action: "quote",
      by: "policy",
    });
    expect(evaluatePolicy(input({ ...base, estimateBasis: "model", confidence: 0.67 })).rule).toBe(
      "P4",
    );
    expect(evaluatePolicy(input({ ...base, estimateBasis: null })).rule).toBe("P3");
    expect(evaluatePolicy(input({ ...base, estimateBasis: null, confidence: 0.67 })).rule).toBe(
      "P4",
    );
  });

  it("P3 quote or goodwill-eligible at >= 0.80", () => {
    expect(evaluatePolicy(input({ confidence: 0.8 }))).toEqual({
      rule: "P3",
      action: "quote",
      by: "policy",
    });
    expect(
      evaluatePolicy(input({ finalClass: "goodwill-eligible", confidence: 1, estimateHours: 5 }))
        .rule,
    ).toBe("P3");
  });

  it("P4 quote or goodwill-eligible in 0.55-<0.80 (0.55, 0.67, 0.79)", () => {
    for (const confidence of [0.55, 0.67, 0.79]) {
      expect(evaluatePolicy(input({ confidence }))).toEqual({
        rule: "P4",
        action: "quote",
        by: "policy",
      });
    }
    expect(
      evaluatePolicy(
        input({ finalClass: "goodwill-eligible", confidence: 0.55, estimateHours: 0.5 }),
      ),
    ).toEqual({
      rule: "P4",
      action: "quote",
      by: "policy",
    });
  });
});
