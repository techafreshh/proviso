import { describe, expect, it } from "vitest";
import { tallySamples } from "../src/core/confidence.ts";
import { type DecideInput, decide } from "../src/core/decide.ts";
import type { Charter } from "../src/core/schemas.ts";
import fixtures from "./fixtures/model-fixtures.json" with { type: "json" };

const baseCharter: Charter = {
  id: "northside",
  project: "Northside Dental",
  client: "Northside Dental",
  currency: "USD",
  sourceText:
    "a five-page website (Home, About, Services, Team, Contact). booking through an embedded scheduler. two rounds of revisions are included. blog content and ongoing posts are not included.",
  clauses: [
    {
      id: "D1",
      kind: "deliverable",
      text: "Five pages",
      sourceQuote: "a five-page website (Home, About, Services, Team, Contact)",
      origin: "proposal",
      verified: true,
    },
    {
      id: "R1",
      kind: "revision",
      text: "Two rounds of revisions are included",
      sourceQuote: "two rounds of revisions are included",
      origin: "proposal",
      verified: true,
    },
    {
      id: "X1",
      kind: "exclusion",
      text: "Blog excluded",
      sourceQuote: "blog content and ongoing posts are not included",
      origin: "proposal",
      verified: true,
    },
  ],
  rateCard: {
    hourlyRate: 60,
    items: [
      { name: "Blog setup", hours: 10 },
      { name: "Contact-detail change", hours: 0.5 },
    ],
  },
  goodwill: { hoursPerMonth: 2, perItemCapHours: 0.75, autoReply: true },
  voice: { styleNotes: "", sample: "" },
  boundaryConfirmed: true,
};

function charter(overrides: Partial<Charter> = {}): Charter {
  return { ...structuredClone(baseCharter), ...overrides };
}

function input(overrides: Partial<DecideInput> = {}): DecideInput {
  return {
    id: "ask_1",
    messageId: "msg_1",
    text: "add a blog with 3 posts",
    kind: "deliverable",
    votes: ["quote", "quote", "quote"],
    winningClass: "quote",
    confidence: 1,
    manipulation: { suspected: false, reason: null, targets: [] },
    citedQuotes: ["blog content and ongoing posts are not included"],
    rateCardItems: ["Blog setup"],
    hoursGuess: 10,
    ...overrides,
  };
}

describe("decide acceptance scenarios", () => {
  it("drops a cited line contained in no clause and forces confidence to 0 via P0", () => {
    const { ask, decision } = decide(
      input({ citedQuotes: ["a line nobody ever wrote"], rateCardItems: [], hoursGuess: 4 }),
      charter({ boundaryConfirmed: false }),
      { hoursGiven: 0 },
    );
    expect(ask.clauses).toEqual([{ id: null, quote: "a line nobody ever wrote", verified: false }]);
    expect(ask.class).toBe("ambiguous");
    expect(ask.grounded).toBe(false);
    expect(ask.confidence).toBe(0);
    expect(decision).toEqual({ rule: "P0", action: "flag", by: "policy" });
    expect(ask.status).toBe("flagged");
  });

  it("grounds a silent-charter quote via the confirmed boundary with a model basis", () => {
    const { ask, decision } = decide(
      input({
        text: "add analytics",
        citedQuotes: [],
        rateCardItems: [],
        hoursGuess: 5,
      }),
      charter(),
      { hoursGiven: 0 },
    );
    expect(ask.class).toBe("quote");
    expect(ask.grounded).toBe(true);
    expect(ask.estimate).toEqual({
      items: [{ name: "add analytics", hours: 5, price: 300, basis: "model" }],
      hours: 5,
      price: 300,
      basis: "model",
    });
    expect(decision).toEqual({ rule: "P3", action: "quote", by: "policy" });
    expect(ask.status).toBe("quoted");
  });

  it("flags the same silent-charter ask when the boundary is unconfirmed", () => {
    const { ask, decision } = decide(
      input({ text: "add analytics", citedQuotes: [], rateCardItems: [], hoursGuess: 5 }),
      charter({ boundaryConfirmed: false }),
      { hoursGiven: 0 },
    );
    expect(ask.class).toBe("ambiguous");
    expect(ask.grounded).toBe(false);
    expect(ask.confidence).toBe(0);
    expect(decision).toEqual({ rule: "P0", action: "flag", by: "policy" });
    expect(ask.status).toBe("flagged");
  });

  it("turns a [quote, quote, included] split into exactly 0.67 and P4, never P2/P3", () => {
    const tallied = tallySamples(
      fixtures.understand_message["can you add a contact form to the team page?"],
    );
    expect(tallied.asks[0]?.confidence).toBe(0.67);

    const { ask, decision } = decide(
      input({ votes: ["quote", "quote", "included"], confidence: 0.67 }),
      charter(),
      { hoursGiven: 0 },
    );
    expect(ask.confidence).toBe(0.67);
    expect(ask.class).toBe("quote");
    expect(decision).toEqual({ rule: "P4", action: "quote", by: "policy" });
    expect(ask.status).toBe("quoted");
  });
});

describe("decide policy rows end to end", () => {
  it("P1/P1b: included asks are logged, low-confidence marked by rule", () => {
    const included = input({
      kind: "revision",
      text: "make the logo bigger",
      winningClass: "included",
      votes: ["included", "included", "included"],
      citedQuotes: ["two rounds of revisions are included"],
      rateCardItems: [],
      hoursGuess: null,
    });
    const high = decide(included, charter(), { hoursGiven: 0 });
    expect(high.decision).toEqual({ rule: "P1", action: "included", by: "policy" });
    expect(high.ask.status).toBe("logged");
    expect(high.ask.estimate).toBeNull();

    const low = decide(
      { ...included, votes: ["included", "included", "quote"], confidence: 0.67 },
      charter(),
      { hoursGiven: 0 },
    );
    expect(low.decision).toEqual({ rule: "P1b", action: "included", by: "policy" });
    expect(low.ask.status).toBe("logged");
  });

  it("P2: a small quote within cap and budget is given, and becomes a quote when the budget is short", () => {
    const small = input({
      kind: "revision",
      text: "change the phone number on the footer",
      citedQuotes: [],
      rateCardItems: ["Contact-detail change"],
      hoursGuess: 0.5,
    });
    const given = decide(small, charter(), { hoursGiven: 0 });
    expect(given.ask.class).toBe("goodwill-eligible");
    expect(given.decision).toEqual({ rule: "P2", action: "goodwill", by: "policy" });
    expect(given.ask.status).toBe("given");

    const short = decide(small, charter(), { hoursGiven: 1.75 });
    expect(short.decision).toEqual({ rule: "P3", action: "quote", by: "policy" });
    expect(short.ask.status).toBe("quoted");
  });

  it("P5: a question is flagged for an answer draft, ahead of P1", () => {
    const { ask, decision } = decide(
      input({
        kind: "question",
        text: "which pages are included?",
        winningClass: "included",
        votes: ["included", "included", "included"],
        citedQuotes: ["a five-page website (Home, About, Services, Team, Contact)"],
        rateCardItems: [],
        hoursGuess: null,
      }),
      charter(),
      { hoursGiven: 0 },
    );
    expect(decision).toEqual({ rule: "P5", action: "answer", by: "policy" });
    expect(ask.status).toBe("flagged");
  });

  it("P0: suspected manipulation flags even an otherwise clean quote", () => {
    const { ask, decision } = decide(
      input({
        manipulation: {
          suspected: true,
          reason: "Pressure and a false claim.",
          targets: ["add a blog with 3 posts"],
        },
      }),
      charter(),
      { hoursGiven: 0 },
    );
    expect(decision).toEqual({ rule: "P0", action: "flag", by: "policy" });
    expect(ask.manipulation.suspected).toBe(true);
    expect(ask.status).toBe("flagged");
  });
});

describe("decide: a guess is never given away, an ungrounded ask is ambiguous", () => {
  const modelGuess = (overrides: Partial<DecideInput> = {}) =>
    input({
      text: "build our new website as part of this package",
      citedQuotes: [],
      rateCardItems: [],
      hoursGuess: 0.25,
      ...overrides,
    });

  it("a unanimous 0.25h model guess is a quote (P3), never goodwill-eligible", () => {
    const { ask, decision } = decide(modelGuess(), charter(), { hoursGiven: 0 });
    expect(ask.estimate?.basis).toBe("model");
    expect(ask.estimate?.hours).toBe(0.25);
    expect(ask.class).toBe("quote");
    expect(decision).toEqual({ rule: "P3", action: "quote", by: "policy" });
    expect(ask.status).toBe("quoted");
  });

  it("the same model guess at 0.67 confidence is P4, never P2", () => {
    const { ask, decision } = decide(
      modelGuess({ votes: ["quote", "quote", "included"], confidence: 0.67 }),
      charter(),
      { hoursGiven: 0 },
    );
    expect(ask.class).toBe("quote");
    expect(decision).toEqual({ rule: "P4", action: "quote", by: "policy" });
    expect(ask.status).toBe("quoted");
  });

  it("a 0.5h rate-card estimate in the same state is goodwill (P2)", () => {
    const { ask, decision } = decide(
      input({
        text: "change the phone number on the footer",
        kind: "revision",
        citedQuotes: [],
        rateCardItems: ["Contact-detail change"],
        hoursGuess: 0.5,
      }),
      charter(),
      { hoursGiven: 0 },
    );
    expect(ask.estimate?.basis).toBe("rate_card");
    expect(ask.estimate?.hours).toBe(0.5);
    expect(ask.class).toBe("goodwill-eligible");
    expect(decision).toEqual({ rule: "P2", action: "goodwill", by: "policy" });
    expect(ask.status).toBe("given");
  });

  it("a mixed estimate (one rate-card item, one guess) is model-basis and never P2", () => {
    const { ask, decision } = decide(
      modelGuess({
        rateCardItems: ["Contact-detail change", "Something unmatched"],
        hoursGuess: 0.25,
      }),
      charter(),
      { hoursGiven: 0 },
    );
    expect(ask.estimate?.basis).toBe("model");
    expect(ask.estimate?.hours).toBe(0.75);
    expect(ask.class).toBe("quote");
    expect(decision.rule).not.toBe("P2");
    expect(decision).toEqual({ rule: "P3", action: "quote", by: "policy" });
  });

  it("an ungrounded included ask is recorded ambiguous at P0", () => {
    const { ask, decision } = decide(
      input({
        kind: "revision",
        text: "make the logo bigger",
        winningClass: "included",
        votes: ["included", "included", "included"],
        citedQuotes: ["a line nobody ever wrote"],
        rateCardItems: [],
        hoursGuess: null,
      }),
      charter(),
      { hoursGiven: 0 },
    );
    expect(ask.class).toBe("ambiguous");
    expect(ask.grounded).toBe(false);
    expect(decision).toEqual({ rule: "P0", action: "flag", by: "policy" });
    expect(ask.status).toBe("flagged");
  });
});

describe("decide purity", () => {
  it("is deterministic and does not mutate its inputs", () => {
    const theInput = input();
    const theCharter = charter();
    const inputBefore = structuredClone(theInput);
    const charterBefore = structuredClone(theCharter);
    const first = decide(theInput, theCharter, { hoursGiven: 0 });
    const second = decide(theInput, theCharter, { hoursGiven: 0 });
    expect(first).toEqual(second);
    expect(theInput).toEqual(inputBefore);
    expect(theCharter).toEqual(charterBefore);
  });
});
