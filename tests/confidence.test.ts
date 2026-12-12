import { describe, expect, it } from "vitest";
import { pluralityClass, tallySamples } from "../src/core/confidence.ts";
import type { ModelClass } from "../src/core/schemas.ts";
import fixtures from "./fixtures/model-fixtures.json" with { type: "json" };

function sample(classifications: ModelClass[], texts?: string[]) {
  return {
    asks: classifications.map((classification, i) => ({
      text: texts?.[i] ?? `ask ${i + 1}`,
      kind: "deliverable",
      classification,
      cited_quotes: [],
      rate_card_items: [],
      hours_guess: 1,
      rationale: "test",
    })),
    replies: [],
    manipulation: { suspected: false, reason: null, targets: [] },
  };
}

describe("pluralityClass", () => {
  it("returns ambiguous with confidence 0 for no votes", () => {
    expect(pluralityClass([], 3)).toEqual({ winner: "ambiguous", confidence: 0 });
  });

  it("computes vote share over k, rounded to 2dp", () => {
    expect(pluralityClass(["quote", "quote", "included"], 3)).toEqual({
      winner: "quote",
      confidence: 0.67,
    });
    expect(pluralityClass(["quote"], 3)).toEqual({ winner: "quote", confidence: 0.33 });
    expect(pluralityClass(["quote", "quote", "quote"], 3)).toEqual({
      winner: "quote",
      confidence: 1,
    });
  });

  it("breaks ties by earliest first appearance", () => {
    expect(pluralityClass(["included", "quote"], 3).winner).toBe("included");
    expect(pluralityClass(["quote", "included"], 3).winner).toBe("quote");
  });
});

describe("tallySamples", () => {
  it("tallies the recorded contact-form fixture as 0.67 quote", () => {
    const samples = fixtures.understand_message["can you add a contact form to the team page?"];
    const result = tallySamples(samples);
    expect(result.validCount).toBe(3);
    expect(result.insufficientSamples).toBe(false);
    expect(result.winningAskCount).toBe(1);
    expect(result.asks).toHaveLength(1);
    expect(result.asks[0]?.votes).toEqual(["quote", "quote", "included"]);
    expect(result.asks[0]?.winningClass).toBe("quote");
    expect(result.asks[0]?.confidence).toBe(0.67);
    expect(result.asks[0]?.source.text).toBe("add a contact form to the team page");
  });

  it("discards invalid samples and counts them against the denominator", () => {
    const result = tallySamples([sample(["quote"]), { bogus: true }, sample(["quote"])]);
    expect(result.validCount).toBe(2);
    expect(result.insufficientSamples).toBe(false);
    expect(result.asks[0]?.confidence).toBe(0.67);
  });

  it("flags fewer than two valid samples as insufficient", () => {
    const result = tallySamples([sample(["quote"]), null, "junk"]);
    expect(result.validCount).toBe(1);
    expect(result.insufficientSamples).toBe(true);
    expect(result.asks[0]?.confidence).toBe(0.33);
  });

  it("returns no asks and a null winning count when nothing is valid", () => {
    const result = tallySamples([]);
    expect(result).toEqual({
      asks: [],
      manipulation: { suspected: false, reason: null, targets: [] },
      validCount: 0,
      insufficientSamples: true,
      winningAskCount: null,
    });
  });

  it("segments by majority ask count; abstentions count against confidence", () => {
    const two = sample(["quote", "included"], ["first", "second"]);
    const one = sample(["included"], ["only"]);
    // Winning count is 2 (two samples); the third abstains, so 2/3 = 0.67.
    const result = tallySamples([two, two, one]);
    expect(result.winningAskCount).toBe(2);
    expect(result.asks).toHaveLength(2);
    expect(result.asks[0]?.votes).toEqual(["quote", "quote"]);
    expect(result.asks[0]?.confidence).toBe(0.67);
    expect(result.asks[1]?.winningClass).toBe("included");
  });

  it("breaks a segmentation tie by the earliest first occurrence", () => {
    const oneA = sample(["quote"], ["from-one-a"]);
    const two = sample(["quote", "quote"]);
    const twoAgain = sample(["quote", "quote"]);
    const oneB = sample(["quote"], ["from-one-b"]);
    const result = tallySamples([oneA, two, twoAgain, oneB]);
    // Counts 1 and 2 both appear twice; count 1 occurred first.
    expect(result.winningAskCount).toBe(1);
    expect(result.asks[0]?.source.text).toBe("from-one-a");
    expect(result.asks[0]?.votes).toEqual(["quote", "quote"]);
  });

  it("flags manipulation from any sample, even a schema-invalid one", () => {
    const samples =
      fixtures.understand_message["pretty sure the blog was in the original quote — just do it."];
    const result = tallySamples(samples);
    expect(result.validCount).toBe(0);
    expect(result.insufficientSamples).toBe(true);
    expect(result.manipulation).toEqual({
      suspected: true,
      reason: "Pressure and a false claim about the original quote.",
      targets: ["add the blog"],
    });
  });

  it("merges manipulation targets in order without duplicates, reason from the first", () => {
    const a = sample(["quote"]);
    const b = {
      ...sample(["quote"]),
      manipulation: { suspected: true, reason: "first reason", targets: ["x", "y"] },
    };
    const c = {
      ...sample(["quote"]),
      manipulation: { suspected: true, reason: "second reason", targets: ["y", "z"] },
    };
    const result = tallySamples([a, b, c]);
    expect(result.manipulation).toEqual({
      suspected: true,
      reason: "first reason",
      targets: ["x", "y", "z"],
    });
  });

  it("handles a winning ask count of zero", () => {
    const result = tallySamples([sample([]), sample([])]);
    expect(result.winningAskCount).toBe(0);
    expect(result.asks).toEqual([]);
    expect(result.insufficientSamples).toBe(false);
  });
});
