import { describe, expect, it } from "vitest";
import {
  CONFIG,
  DEFAULT_MODEL_ID,
  DEFAULT_RPM,
  FOLLOWUP_AFTER_HOURS,
  HIGH_CONFIDENCE,
  K,
  LLM_TIMEOUT_MS,
  LOW_CONFIDENCE,
  MAX_MESSAGE_CHARS,
  MAX_MESSAGES_PER_SESSION,
  MODEL_CALLS_PER_DAY,
  TEMPERATURE,
} from "../src/core/config.ts";
import {
  AskSchema,
  CharterSchema,
  ClientMessageSchema,
  DraftOutputSchema,
  ExtractCharterOutputSchema,
  LedgerSchema,
  MESSAGE_TOO_LONG,
  modelJsonSchema,
  UnderstandMessageOutputSchema,
} from "../src/core/schemas.ts";
import fixtures from "./fixtures/model-fixtures.json" with { type: "json" };

const validCharter = {
  id: "northside",
  project: "Northside Dental — website + booking automation",
  client: "Northside Dental",
  currency: "USD",
  sourceText:
    "a five-page website (Home, About, Services, Team, Contact). booking through an embedded scheduler. two rounds of revisions are included. blog content and ongoing posts are not included.",
  clauses: [
    {
      id: "D1",
      kind: "deliverable",
      text: "Five pages: Home, About, Services, Team, Contact",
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
      text: "Blog and ongoing posts are excluded",
      sourceQuote: "blog content and ongoing posts are not included",
      origin: "proposal",
      verified: true,
    },
    {
      id: "B1",
      kind: "boundary",
      text: "The deliverables list is the complete scope; anything not listed is new work",
      sourceQuote: null,
      origin: "owner_confirmed",
      verified: true,
    },
  ],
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
  voice: { styleNotes: "warm, short, no jargon", sample: "Thanks for asking." },
  boundaryConfirmed: true,
};

const validAsk = {
  id: "ask_01",
  messageId: "msg_01",
  text: "add a blog with 3 posts",
  kind: "deliverable",
  class: "quote",
  votes: ["quote", "quote", "quote"],
  confidence: 1,
  manipulation: { suspected: false, reason: null, targets: [] },
  clauses: [{ id: "X1", quote: "blog content and ongoing posts are not included", verified: true }],
  grounded: true,
  estimate: {
    items: [{ name: "Blog setup", hours: 10, price: 600, basis: "rate_card" }],
    hours: 10,
    price: 600,
    basis: "rate_card",
  },
  decision: { rule: "P3", action: "quote", by: "policy" },
  status: "quoted",
  drafts: [{ type: "change_order", text: "…" }],
};

describe("config defaults", () => {
  it("exports exactly the eleven specified defaults", () => {
    expect(K).toBe(3);
    expect(TEMPERATURE).toBe(0.7);
    expect(LOW_CONFIDENCE).toBe(0.55);
    expect(HIGH_CONFIDENCE).toBe(0.8);
    expect(FOLLOWUP_AFTER_HOURS).toBe(72);
    expect(MAX_MESSAGES_PER_SESSION).toBe(40);
    expect(MAX_MESSAGE_CHARS).toBe(300);
    expect(MODEL_CALLS_PER_DAY).toBe(2000);
    expect(LLM_TIMEOUT_MS).toBe(20000);
    expect(DEFAULT_MODEL_ID).toBe("meta/muse-ember-1.1:free");
    expect(DEFAULT_RPM).toBe(18);
  });

  it("CONFIG mirrors the named constants", () => {
    expect(CONFIG).toEqual({
      k: 3,
      temperature: 0.7,
      lowConfidence: 0.55,
      highConfidence: 0.8,
      followupAfterHours: 72,
      maxMessagesPerSession: 40,
      maxMessageChars: 300,
      modelCallsPerDay: 2000,
      llmTimeoutMs: 20000,
      model: "meta/muse-ember-1.1:free",
      rpm: 18,
    });
  });
});

describe("domain schemas", () => {
  it("accepts a full valid Charter", () => {
    expect(CharterSchema.parse(validCharter)).toEqual(validCharter);
  });

  it("rejects an invalid clause kind", () => {
    const bad = structuredClone(validCharter);
    bad.clauses[0].kind = "deliverable-ish" as never;
    expect(CharterSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects an invalid clause origin", () => {
    const bad = structuredClone(validCharter);
    bad.clauses[0].origin = "guessed" as never;
    expect(CharterSchema.safeParse(bad).success).toBe(false);
  });

  it("accepts a full valid Ask and rejects confidence above 1", () => {
    expect(AskSchema.parse(validAsk).decision?.rule).toBe("P3");
    const bad = { ...validAsk, confidence: 1.2 };
    expect(AskSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects a Ledger with a negative field", () => {
    const bad = { agreed: -1, quotedNotAgreed: 0, goodwillHoursGiven: 0, goodwillHoursPerMonth: 2 };
    expect(LedgerSchema.safeParse(bad).success).toBe(false);
    expect(
      LedgerSchema.safeParse({
        agreed: 0,
        quotedNotAgreed: 600,
        goodwillHoursGiven: 0.5,
        goodwillHoursPerMonth: 2,
      }).success,
    ).toBe(true);
  });

  it("ClientMessageSchema accepts exactly 300 chars and rejects 301 as message_too_long", () => {
    expect(ClientMessageSchema.parse({ text: "a".repeat(300) }).text).toHaveLength(300);
    const result = ClientMessageSchema.safeParse({ text: "a".repeat(301) });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe(MESSAGE_TOO_LONG);
      expect(MESSAGE_TOO_LONG).toBe("message_too_long");
    }
  });

  it("ClientMessageSchema rejects empty text after trimming", () => {
    expect(ClientMessageSchema.safeParse({ text: "   " }).success).toBe(false);
  });
});

describe("model wire schemas against recorded fixtures", () => {
  it("every understand_message sample parses except the designated invalid one", () => {
    for (const [key, samples] of Object.entries(fixtures.understand_message)) {
      for (const sample of samples) {
        const result = UnderstandMessageOutputSchema.safeParse(sample);
        if (key.includes("pretty sure the blog")) {
          expect(result.success).toBe(false);
        } else {
          expect(result.success).toBe(true);
        }
      }
    }
  });

  it("the extract_charter fixture parses and carries no verified flag", () => {
    for (const output of Object.values(fixtures.extract_charter)) {
      const parsed = ExtractCharterOutputSchema.parse(output);
      expect(parsed.rate_card.hourly_rate).toBe(60);
      for (const clause of parsed.clauses) {
        expect(clause).not.toHaveProperty("verified");
      }
    }
  });

  it("the draft fixture parses and contains no amounts", () => {
    // The one designated mismatched-amount fixture intentionally invents a
    // price in prose so the rejection path can be exercised end to end; it
    // must still be schema-valid, and every other draft stays amount-free.
    const mismatchedKey = "change_order:add a contact form to the team page";
    for (const [key, output] of Object.entries(fixtures.draft)) {
      const parsed = DraftOutputSchema.parse(output);
      expect(parsed).not.toHaveProperty("price");
      if (key === mismatchedKey) {
        expect(parsed.body).toContain("$450");
      } else {
        expect(parsed.body).not.toMatch(/\d/);
        expect(parsed.body).not.toMatch(/[$€£]/);
        expect(parsed.subject ?? "").not.toMatch(/[$€£]/);
        for (const bullet of parsed.bullets) {
          expect(bullet).not.toMatch(/[$€£]/);
        }
      }
    }
  });
});

describe("modelJsonSchema", () => {
  it("returns an object schema with the expected top-level properties per shape", () => {
    const extract = modelJsonSchema("extract_charter") as {
      type?: unknown;
      properties?: Record<string, unknown>;
    };
    expect(extract.type).toBe("object");
    expect(Object.keys(extract.properties ?? {})).toEqual(
      expect.arrayContaining(["project", "client", "currency", "clauses", "rate_card"]),
    );

    const understand = modelJsonSchema("understand_message") as {
      type?: unknown;
      properties?: Record<string, unknown>;
    };
    expect(understand.type).toBe("object");
    expect(Object.keys(understand.properties ?? {})).toEqual(
      expect.arrayContaining(["asks", "replies", "manipulation"]),
    );

    const draft = modelJsonSchema("draft") as {
      type?: unknown;
      properties?: Record<string, unknown>;
    };
    expect(draft.type).toBe("object");
    expect(Object.keys(draft.properties ?? {})).toEqual(
      expect.arrayContaining(["subject", "body", "bullets"]),
    );
  });
});
