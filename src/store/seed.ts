import { type Charter, CharterSchema } from "../core/schemas.ts";

// Minimal-valid Northside seed (PRD Appendix B/D values). The final seed file
// (issue #4, src/seed/) replaces this placeholder later without touching the
// adapters. Parsed at module load so any drift from CharterSchema fails fast.
// Every proposal clause's sourceQuote appears verbatim in sourceText.
export const NORTHSIDE_SEED: Charter = CharterSchema.parse({
  id: "northside",
  project: "Northside Dental — website + booking automation",
  client: "Northside Dental",
  currency: "USD",
  sourceText:
    "Northside Dental proposal. Scope: a five-page website (Home, About, Services, Team, Contact); " +
    "booking through an embedded scheduler; two rounds of revisions are included. " +
    "Not included: blog content and ongoing posts are not included; " +
    "copywriting beyond supplied text is not included; " +
    "hosting fees are not included; logo design is not included.",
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
      id: "D2",
      kind: "deliverable",
      text: "Booking through an embedded scheduler",
      sourceQuote: "booking through an embedded scheduler",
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
      text: "Blog content and ongoing posts are not included",
      sourceQuote: "blog content and ongoing posts are not included",
      origin: "proposal",
      verified: true,
    },
    {
      id: "X2",
      kind: "exclusion",
      text: "Copywriting beyond supplied text is not included",
      sourceQuote: "copywriting beyond supplied text is not included",
      origin: "proposal",
      verified: true,
    },
    {
      id: "X3",
      kind: "exclusion",
      text: "Hosting fees are not included",
      sourceQuote: "hosting fees are not included",
      origin: "proposal",
      verified: true,
    },
    {
      id: "X4",
      kind: "exclusion",
      text: "Logo design is not included",
      sourceQuote: "logo design is not included",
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
});
