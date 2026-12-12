import { describe, expect, it } from "vitest";
import { MAX_MODEL_HOURS, MIN_MODEL_HOURS, priceEstimate } from "../src/core/price.ts";
import type { Charter } from "../src/core/schemas.ts";

const charter: Charter = {
  id: "northside",
  project: "Northside Dental",
  client: "Northside Dental",
  currency: "USD",
  sourceText: "blog content and ongoing posts are not included.",
  clauses: [],
  rateCard: {
    hourlyRate: 60,
    items: [
      { name: "Additional page", hours: 6 },
      { name: "Blog setup", hours: 10 },
      { name: "Blog setup, no posts", hours: 6 },
      { name: "Contact-detail change", hours: 0.5 },
    ],
  },
  goodwill: { hoursPerMonth: 2, perItemCapHours: 0.75, autoReply: true },
  voice: { styleNotes: "", sample: "" },
  boundaryConfirmed: true,
};

describe("priceEstimate rate-card items", () => {
  it("uses charter hours and price for a whole-name match", () => {
    const estimate = priceEstimate(
      { askText: "add a blog", rateCardItems: ["Blog setup"], hoursGuess: 99 },
      charter,
    );
    expect(estimate).toEqual({
      items: [{ name: "Blog setup", hours: 10, price: 600, basis: "rate_card" }],
      hours: 10,
      price: 600,
      basis: "rate_card",
    });
  });

  it("matches after case and whitespace normalisation, returning the canonical name", () => {
    const estimate = priceEstimate(
      { askText: "add a blog", rateCardItems: ["  BLOG   setup "], hoursGuess: null },
      charter,
    );
    expect(estimate.items[0]).toEqual({
      name: "Blog setup",
      hours: 10,
      price: 600,
      basis: "rate_card",
    });
  });

  it("does not substring-match: a near name falls back to the model guess", () => {
    const onlyNoPosts: Charter = {
      ...structuredClone(charter),
      rateCard: { hourlyRate: 60, items: [{ name: "Blog setup, no posts", hours: 6 }] },
    };
    const estimate = priceEstimate(
      { askText: "add a blog", rateCardItems: ["Blog setup"], hoursGuess: 10 },
      onlyNoPosts,
    );
    expect(estimate.items[0]).toEqual({
      name: "Blog setup",
      hours: 10,
      price: 600,
      basis: "model",
    });
    expect(estimate.basis).toBe("model");
  });

  it("sums several rate-card items and keeps a rate_card basis", () => {
    const estimate = priceEstimate(
      {
        askText: "blog and page",
        rateCardItems: ["Blog setup", "Additional page"],
        hoursGuess: null,
      },
      charter,
    );
    expect(estimate.hours).toBe(16);
    expect(estimate.price).toBe(960);
    expect(estimate.basis).toBe("rate_card");
  });
});

describe("priceEstimate model items", () => {
  it("clamps the model guess to 0.25-80 hours", () => {
    expect(MIN_MODEL_HOURS).toBe(0.25);
    expect(MAX_MODEL_HOURS).toBe(80);
    const low = priceEstimate({ askText: "x", rateCardItems: ["Unknown"], hoursGuess: 0 }, charter);
    expect(low.items[0]?.hours).toBe(0.25);
    expect(low.items[0]?.price).toBe(15);
    const high = priceEstimate(
      { askText: "x", rateCardItems: ["Unknown"], hoursGuess: 500 },
      charter,
    );
    expect(high.items[0]?.hours).toBe(80);
    expect(high.items[0]?.price).toBe(4800);
    const nullGuess = priceEstimate(
      { askText: "x", rateCardItems: ["Unknown"], hoursGuess: null },
      charter,
    );
    expect(nullGuess.items[0]?.hours).toBe(0.25);
  });

  it("uses one fallback model item named by the ask text when nothing is requested", () => {
    const estimate = priceEstimate(
      { askText: "add analytics", rateCardItems: [], hoursGuess: 5 },
      charter,
    );
    expect(estimate).toEqual({
      items: [{ name: "add analytics", hours: 5, price: 300, basis: "model" }],
      hours: 5,
      price: 300,
      basis: "model",
    });
  });

  it("prices a mixed estimate as model overall and rounds prices to 2dp", () => {
    const oddRate: Charter = {
      ...structuredClone(charter),
      rateCard: { hourlyRate: 33.333, items: [{ name: "Blog setup", hours: 10 }] },
    };
    const estimate = priceEstimate(
      { askText: "blog plus mystery", rateCardItems: ["Blog setup", "Mystery"], hoursGuess: 1 },
      oddRate,
    );
    expect(estimate.items[0]?.price).toBe(333.33);
    expect(estimate.items[1]?.price).toBe(33.33);
    expect(estimate.price).toBe(366.66);
    expect(estimate.basis).toBe("model");
  });
});
