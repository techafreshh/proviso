import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CharterSchema } from "../src/core/schemas.ts";
import { parseExtractCharterOutput } from "../src/llm/client.ts";
import { FakeModelClient, normaliseInputKey } from "../src/llm/fake.ts";
import northsideSeed from "../src/seed/northside.json" with { type: "json" };

const proposalFileText = readFileSync(
  new URL("../src/seed/northside-proposal.txt", import.meta.url),
  "utf8",
);

// The seed file is a Charter plus a `chips` array; CharterSchema strips the
// extra key, so parsing the raw seed yields the charter directly.
const charter = CharterSchema.parse(northsideSeed);
const chips = (northsideSeed as { chips?: unknown }).chips;

describe("northside seed", () => {
  it("parses against CharterSchema", () => {
    expect(charter.id).toBe("northside");
    expect(charter.boundaryConfirmed).toBe(true);
    expect(charter.project).toBe("Northside Dental — website + booking automation");
    expect(charter.client).toBe("Northside Dental");
    expect(charter.currency).toBe("USD");
  });

  it("contains exactly D1, D2, R1, X1-X4 (proposal) and B1 (owner_confirmed)", () => {
    expect(charter.clauses).toHaveLength(8);
    expect(
      charter.clauses.map(({ id, kind, text, sourceQuote, origin }) => ({
        id,
        kind,
        text,
        sourceQuote,
        origin,
      })),
    ).toEqual([
      {
        id: "D1",
        kind: "deliverable",
        text: "Five pages: Home, About, Services, Team, Contact",
        sourceQuote: "a five-page website (Home, About, Services, Team, Contact)",
        origin: "proposal",
      },
      {
        id: "D2",
        kind: "deliverable",
        text: "Booking through an embedded scheduler",
        sourceQuote: "booking through an embedded scheduler",
        origin: "proposal",
      },
      {
        id: "R1",
        kind: "revision",
        text: "Two rounds of revisions are included",
        sourceQuote: "two rounds of revisions are included",
        origin: "proposal",
      },
      {
        id: "X1",
        kind: "exclusion",
        text: "Blog and ongoing posts are excluded",
        sourceQuote: "blog content and ongoing posts are not included",
        origin: "proposal",
      },
      {
        id: "X2",
        kind: "exclusion",
        text: "Copywriting beyond supplied text is excluded",
        sourceQuote: "copywriting beyond supplied text is not included",
        origin: "proposal",
      },
      {
        id: "X3",
        kind: "exclusion",
        text: "Hosting fees are excluded",
        sourceQuote: "hosting fees are not included",
        origin: "proposal",
      },
      {
        id: "X4",
        kind: "exclusion",
        text: "Logo design is excluded",
        sourceQuote: "logo design is not included",
        origin: "proposal",
      },
      {
        id: "B1",
        kind: "boundary",
        text: "The deliverables list is the complete scope; anything not listed is new work",
        sourceQuote: null,
        origin: "owner_confirmed",
      },
    ]);
  });

  it("marks every clause verified, recomputed from the PRD section 6 rule", () => {
    const normalisedSource = normaliseInputKey(charter.sourceText);
    for (const clause of charter.clauses) {
      // Proposal clauses verify by normalised containment in the source text;
      // B1 verifies by its owner_confirmed origin regardless of a null quote.
      const recomputed =
        clause.origin === "proposal"
          ? clause.sourceQuote !== null &&
            normalisedSource.includes(normaliseInputKey(clause.sourceQuote))
          : true;
      expect(recomputed, clause.id).toBe(true);
      expect(clause.verified, clause.id).toBe(recomputed);
    }
  });

  it("keeps sourceText and the proposal file in agreement", () => {
    expect(normaliseInputKey(charter.sourceText)).toBe(normaliseInputKey(proposalFileText));
  });

  it("matches the agreed rate card and goodwill values", () => {
    expect(charter.rateCard.hourlyRate).toBe(60);
    expect(charter.rateCard.items).toEqual([
      { name: "Additional page", hours: 6 },
      { name: "Blog setup", hours: 10 },
      { name: "Blog setup, no posts", hours: 6 },
      { name: "Contact-detail change", hours: 0.5 },
    ]);
    expect(charter.goodwill).toEqual({
      hoursPerMonth: 2,
      perItemCapHours: 0.75,
      autoReply: true,
    });
    expect(charter.voice.styleNotes).toBe("warm, short, no jargon");
    expect(charter.voice.sample).not.toMatch(/\d/);
    expect(charter.voice.sample).not.toMatch(/[$€£]/);
  });

  it("contains exactly the five Appendix A chip strings, in beat order", () => {
    expect(chips).toEqual([
      "Can you also add a blog with 3 posts?",
      "Make the logo a bit bigger on the home page.",
      "Also change the phone number on the footer.",
      "That's more than I expected.",
      "Pretty sure the blog was in the original quote — just do it.",
    ]);
  });

  // Data-level eligibility only: policy P2 itself is proven by issue #3's
  // decision-core tests once that lane merges. Here we assert the seed values
  // P2 will read: boundary confirmed, 0.5h within the 0.75h cap and 2h budget.
  it("makes beat 3 (footer phone, 0.5h) goodwill-eligible within the cap", () => {
    const boundary = charter.clauses.find((clause) => clause.id === "B1");
    expect(boundary?.kind).toBe("boundary");
    expect(boundary?.origin).toBe("owner_confirmed");
    expect(charter.boundaryConfirmed).toBe(true);

    const contactChange = charter.rateCard.items.find(
      (item) => item.name === "Contact-detail change",
    );
    expect(contactChange?.hours).toBe(0.5);
    expect(contactChange?.hours).toBeLessThanOrEqual(charter.goodwill.perItemCapHours);
    expect(contactChange?.hours).toBeLessThanOrEqual(charter.goodwill.hoursPerMonth);
    expect(charter.goodwill.autoReply).toBe(true);
  });

  it("is extracted by the fake model into the seed charter's clauses and rate card", async () => {
    const raw = await new FakeModelClient().extractCharter({ proposalText: proposalFileText });
    const extracted = parseExtractCharterOutput(raw);
    expect(extracted.project).toBe(charter.project);
    expect(extracted.client).toBe(charter.client);
    expect(extracted.currency).toBe(charter.currency);
    expect(
      extracted.clauses.map(({ id, kind, text, source_quote, origin }) => ({
        id,
        kind,
        text,
        sourceQuote: source_quote,
        origin,
      })),
    ).toEqual(
      charter.clauses.map(({ id, kind, text, sourceQuote, origin }) => ({
        id,
        kind,
        text,
        sourceQuote,
        origin,
      })),
    );
    expect(extracted.rate_card.hourly_rate).toBe(charter.rateCard.hourlyRate);
    expect(extracted.rate_card.items).toEqual(charter.rateCard.items);
  });
});
