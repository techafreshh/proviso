import { describe, expect, it } from "vitest";
import type { Charter } from "../src/core/schemas.ts";
import {
  isClauseVerified,
  isGrounded,
  normaliseText,
  verifyCitations,
  verifyClauses,
} from "../src/core/verify.ts";

const validCharter: Charter = {
  id: "northside",
  project: "Northside Dental",
  client: "Northside Dental",
  currency: "USD",
  sourceText:
    "a five-page website (Home, About, Services, Team, Contact). booking through an embedded scheduler. two rounds of revisions are included. blog content and ongoing posts are not included. extra source-only line.",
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
    {
      id: "B1",
      kind: "boundary",
      text: "Complete scope",
      sourceQuote: null,
      origin: "owner_confirmed",
      verified: true,
    },
  ],
  rateCard: { hourlyRate: 60, items: [{ name: "Blog setup", hours: 10 }] },
  goodwill: { hoursPerMonth: 2, perItemCapHours: 0.75, autoReply: true },
  voice: { styleNotes: "", sample: "" },
  boundaryConfirmed: true,
};

function charterWith(overrides: Partial<Charter>): Charter {
  return { ...structuredClone(validCharter), ...overrides };
}

describe("normaliseText", () => {
  it("trims, lowercases and collapses whitespace", () => {
    expect(normaliseText("  Blog\t Content\n  Posts ")).toBe("blog content posts");
    expect(normaliseText("")).toBe("");
  });
});

describe("isClauseVerified", () => {
  it("verifies owner_confirmed and owner_added clauses without a source quote", () => {
    const charter = charterWith({});
    expect(isClauseVerified(charter.clauses[3], charter)).toBe(true);
    expect(
      isClauseVerified({ ...charter.clauses[3], id: "A1", origin: "owner_added" }, charter),
    ).toBe(true);
  });

  it("verifies a proposal clause whose quote appears in the source text", () => {
    expect(isClauseVerified(validCharter.clauses[0], validCharter)).toBe(true);
  });

  it("recomputes verification instead of trusting the stored flag", () => {
    const charter = charterWith({});
    // Stored false but genuinely in sourceText -> verified.
    expect(isClauseVerified({ ...validCharter.clauses[0], verified: false }, charter)).toBe(true);
    // Stored true but absent from sourceText -> not verified.
    const absent = {
      ...validCharter.clauses[0],
      sourceQuote: "never written here",
      verified: true,
    };
    expect(isClauseVerified(absent, charter)).toBe(false);
  });

  it("rejects proposal clauses with a null or empty source quote", () => {
    const base = validCharter.clauses[0];
    expect(isClauseVerified({ ...base, sourceQuote: null }, validCharter)).toBe(false);
    expect(isClauseVerified({ ...base, sourceQuote: "   " }, validCharter)).toBe(false);
  });

  it("verifyClauses returns corrected clones and does not mutate the charter", () => {
    const charter = charterWith({});
    charter.clauses[0] = { ...charter.clauses[0], verified: false };
    charter.clauses[1] = { ...charter.clauses[1], sourceQuote: "absent", verified: true };
    const before = structuredClone(charter);
    const verified = verifyClauses(charter);
    expect(verified[0]?.verified).toBe(true);
    expect(verified[1]?.verified).toBe(false);
    expect(charter).toEqual(before);
    expect(verified[0]).not.toBe(charter.clauses[0]);
  });
});

describe("verifyCitations", () => {
  it("verifies a citation contained in a clause source quote", () => {
    const result = verifyCitations(["blog content and ongoing posts"], validCharter);
    expect(result.clauses).toEqual([
      { id: "X1", quote: "blog content and ongoing posts", verified: true },
    ]);
    expect(result.droppedQuotes).toEqual([]);
    expect(result.verifiedKinds).toEqual(["exclusion"]);
  });

  it("verifies a citation that fully contains the clause source quote", () => {
    const citation = "note: blog content and ongoing posts are not included (clause X1)";
    const result = verifyCitations([citation], validCharter);
    expect(result.clauses).toEqual([{ id: "X1", quote: citation, verified: true }]);
  });

  it("matches after case and whitespace normalisation", () => {
    const result = verifyCitations(
      ["  BLOG   content and ongoing\nposts are NOT included "],
      validCharter,
    );
    expect(result.clauses[0]?.verified).toBe(true);
    expect(result.verifiedKinds).toEqual(["exclusion"]);
  });

  it("drops a cited line contained in no clause source quote", () => {
    const result = verifyCitations(["analytics are included as standard"], validCharter);
    expect(result.clauses).toEqual([
      { id: null, quote: "analytics are included as standard", verified: false },
    ]);
    expect(result.droppedQuotes).toEqual(["analytics are included as standard"]);
    expect(result.verifiedKinds).toEqual([]);
  });

  it("drops a line present in sourceText but matching no clause", () => {
    const result = verifyCitations(["extra source-only line"], validCharter);
    expect(result.clauses[0]).toEqual({
      id: null,
      quote: "extra source-only line",
      verified: false,
    });
    expect(result.droppedQuotes).toEqual(["extra source-only line"]);
  });

  it("drops citations that only match an unverified clause", () => {
    const charter = charterWith({});
    charter.clauses[2] = {
      ...charter.clauses[2],
      sourceQuote: "absent from source text",
      verified: true,
    };
    const result = verifyCitations(["absent from source text"], charter);
    expect(result.clauses[0]?.verified).toBe(false);
    expect(result.droppedQuotes).toEqual(["absent from source text"]);
  });

  it("never matches an empty citation and collects kinds once", () => {
    const result = verifyCitations(
      ["", "two rounds of revisions are included", "two rounds of revisions"],
      validCharter,
    );
    expect(result.clauses[0]).toEqual({ id: null, quote: "", verified: false });
    expect(result.droppedQuotes).toEqual([""]);
    expect(result.verifiedKinds).toEqual(["revision"]);
  });
});

describe("isGrounded", () => {
  it("grounds included on a verified deliverable or revision only", () => {
    expect(isGrounded("included", ["deliverable"], validCharter)).toBe(true);
    expect(isGrounded("included", ["revision"], validCharter)).toBe(true);
    expect(isGrounded("included", ["exclusion"], validCharter)).toBe(false);
    expect(isGrounded("included", [], validCharter)).toBe(false);
  });

  it("grounds quote on excerpt exclusion or revision, or confirmed boundary", () => {
    expect(isGrounded("quote", ["exclusion"], validCharter)).toBe(true);
    expect(isGrounded("quote", ["revision"], validCharter)).toBe(true);
    expect(isGrounded("quote", [], validCharter)).toBe(true); // boundaryConfirmed
    expect(isGrounded("quote", [], charterWith({ boundaryConfirmed: false }))).toBe(false);
  });

  it("does not ground quote via the boundary when a deliverable was cited", () => {
    expect(isGrounded("quote", ["deliverable"], validCharter)).toBe(false);
    expect(isGrounded("goodwill-eligible", ["deliverable"], validCharter)).toBe(false);
    expect(isGrounded("goodwill-eligible", ["exclusion"], validCharter)).toBe(true);
    expect(isGrounded("goodwill-eligible", [], validCharter)).toBe(true);
  });

  it("never grounds ambiguous", () => {
    expect(isGrounded("ambiguous", ["exclusion"], validCharter)).toBe(false);
    expect(isGrounded("ambiguous", ["deliverable", "revision"], validCharter)).toBe(false);
    expect(isGrounded("ambiguous", [], validCharter)).toBe(false);
  });
});
