import { describe, expect, it } from "vitest";
import type { Ask, Charter, DraftRecord } from "../src/core/schemas.ts";
import {
  buildCharterPatch,
  charterItemEntries,
  charterSettingsKey,
  estimateText,
  formatHours,
  formatMoney,
  isLowConfidence,
  partitionQueues,
  primaryDraftForAsk,
  scopeLinesForAsk,
  voteText,
} from "../src/ui/lib.ts";

// Pure projection tests for the owner desk helpers (issue #12): the five
// acceptance behaviours rest on these shapes, exercised here with no DOM,
// no network and no model.

const CONFIG = { k: 3, lowConfidence: 0.55, highConfidence: 0.8 };

function makeCharter(): Charter {
  return {
    id: "northside",
    project: "Northside Dental — website + booking automation",
    client: "Northside Dental",
    currency: "USD",
    sourceText: "Blog content and ongoing posts are not included.",
    clauses: [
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
        text: "The deliverables list is the complete scope",
        sourceQuote: null,
        origin: "owner_confirmed",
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
    voice: { styleNotes: "warm, short", sample: "Thanks for asking." },
    boundaryConfirmed: true,
  };
}

function makeAsk(overrides: Partial<Ask> = {}): Ask {
  return {
    id: "ask-1",
    messageId: "msg-1",
    text: "Can you also add a blog with 3 posts?",
    kind: "deliverable",
    class: "quote",
    votes: ["quote", "quote", "quote"],
    confidence: 1,
    manipulation: { suspected: false, reason: null, targets: [] },
    clauses: [],
    grounded: true,
    estimate: {
      items: [{ name: "Blog setup", hours: 10, price: 600, basis: "rate_card" }],
      hours: 10,
      price: 600,
      basis: "rate_card",
    },
    decision: { rule: "P3", action: "quote", by: "policy" },
    status: "quoted",
    drafts: [],
    ...overrides,
  };
}

describe("partitionQueues", () => {
  it("buckets flagged, awaiting-approval and negotiating asks by status only", () => {
    const asks = [
      makeAsk({ id: "f", status: "flagged" }),
      makeAsk({ id: "q", status: "quoted" }),
      makeAsk({ id: "a", status: "approved" }),
      makeAsk({ id: "e", status: "edited" }),
      makeAsk({ id: "n", status: "negotiating" }),
      makeAsk({ id: "l", status: "logged" }),
      makeAsk({ id: "s", status: "sent" }),
      makeAsk({ id: "g", status: "given" }),
    ];
    const queues = partitionQueues(asks);
    expect(queues.flagged.map((ask) => ask.id)).toEqual(["f"]);
    expect(queues.awaitingApproval.map((ask) => ask.id)).toEqual(["q", "a", "e"]);
    expect(queues.negotiating.map((ask) => ask.id)).toEqual(["n"]);
  });

  it("puts a sent ask carrying a nudge draft in awaiting approval, and a plain sent ask in no queue", () => {
    const asks = [
      makeAsk({
        id: "sn",
        status: "sent",
        drafts: [{ type: "nudge", text: "just checking in" }],
      }),
      makeAsk({ id: "s", status: "sent", drafts: [{ type: "change_order", text: "sent text" }] }),
    ];
    const queues = partitionQueues(asks);
    expect(queues.awaitingApproval.map((ask) => ask.id)).toEqual(["sn"]);
    expect(queues.flagged.map((ask) => ask.id)).toEqual([]);
    expect(queues.negotiating.map((ask) => ask.id)).toEqual([]);
  });
});

describe("voteText", () => {
  it("reads unanimous and split votes against denominator k", () => {
    expect(voteText(makeAsk({ votes: ["quote", "quote", "quote"] }), 3)).toBe(
      "3 of 3 samples agreed",
    );
    expect(voteText(makeAsk({ votes: ["quote", "quote"] }), 3)).toBe("2 of 3 samples agreed");
    expect(voteText(makeAsk({ votes: [] }), 3)).toBe("0 of 3 samples agreed");
  });
});

describe("isLowConfidence", () => {
  it("marks the 0.67 band and not unanimous or sub-threshold asks", () => {
    expect(isLowConfidence(makeAsk({ confidence: 0.67 }), CONFIG)).toBe(true);
    expect(isLowConfidence(makeAsk({ confidence: 1 }), CONFIG)).toBe(false);
    expect(isLowConfidence(makeAsk({ confidence: 0.8 }), CONFIG)).toBe(false);
    expect(isLowConfidence(makeAsk({ confidence: 0.33 }), CONFIG)).toBe(false);
  });
});

describe("primaryDraftForAsk", () => {
  const drafts: DraftRecord[] = [
    { type: "change_order", text: "change order text" },
    { type: "client_note", text: "client note text" },
    { type: "hold_note", text: "hold note text" },
  ];

  it("picks the hold note for negotiating asks", () => {
    const ask = makeAsk({ status: "negotiating", drafts });
    expect(primaryDraftForAsk(ask)?.type).toBe("hold_note");
  });

  it("picks the last draft for flagged asks", () => {
    const ask = makeAsk({ status: "flagged", drafts });
    expect(primaryDraftForAsk(ask)?.text).toBe("hold note text");
  });

  it("picks the change order otherwise", () => {
    const ask = makeAsk({ status: "quoted", drafts });
    expect(primaryDraftForAsk(ask)?.type).toBe("change_order");
  });

  it("picks the nudge for a sent ask carrying one", () => {
    const ask = makeAsk({
      status: "sent",
      drafts: [
        { type: "nudge", text: "just checking in" },
        { type: "change_order", text: "change order text" },
        { type: "client_note", text: "client note text" },
      ],
    });
    expect(primaryDraftForAsk(ask)?.type).toBe("nudge");
    expect(primaryDraftForAsk(ask)?.text).toBe("just checking in");
  });
});

describe("scopeLinesForAsk", () => {
  it("resolves verified citations to clause source lines with origin, and drops the rest", () => {
    const ask = makeAsk({
      clauses: [
        { id: "X1", quote: "blog content and ongoing posts are not included", verified: true },
        { id: null, quote: "an invented line that matches nothing", verified: false },
      ],
    });
    const scope = scopeLinesForAsk(ask, makeCharter());
    expect(scope.verified).toHaveLength(1);
    expect(scope.verified[0]?.text).toBe("blog content and ongoing posts are not included");
    expect(scope.verified[0]?.origin).toBe("proposal");
    expect(scope.verified[0]?.kind).toBe("exclusion");
    expect(scope.dropped).toEqual(["an invented line that matches nothing"]);
  });

  it("deduplicates repeated dropped citations", () => {
    const ask = makeAsk({
      clauses: [
        { id: null, quote: "no such line", verified: false },
        { id: null, quote: "no such line", verified: false },
        { id: null, quote: "another invented line", verified: false },
      ],
    });
    expect(scopeLinesForAsk(ask, makeCharter()).dropped).toEqual([
      "no such line",
      "another invented line",
    ]);
  });
});

describe("charterSettingsKey", () => {
  it("is equal for a freshly parsed equal charter and differs on a real settings change", () => {
    const charter = makeCharter();
    const reparsed = JSON.parse(JSON.stringify(charter)) as Charter;
    expect(reparsed).not.toBe(charter);
    expect(charterSettingsKey(reparsed)).toBe(charterSettingsKey(charter));
    const changed = makeCharter();
    changed.rateCard = { ...changed.rateCard, hourlyRate: 80 };
    expect(charterSettingsKey(changed)).not.toBe(charterSettingsKey(charter));
  });
});

describe("money and hours formatting", () => {
  it("renders the canonical trimmed no-space USD form", () => {
    expect(formatMoney(800, "USD")).toBe("$800");
    expect(formatMoney(600)).toBe("$600");
    expect(formatMoney(0.5 * 60, "USD")).toBe("$30");
    expect(formatHours(10)).toBe("10h");
    expect(formatHours(0.5)).toBe("0.5h");
  });

  it("renders the stored estimate with its basis, never recomputed", () => {
    expect(estimateText(makeAsk(), "USD")).toBe("Estimate: $600 (10h, basis: rate_card)");
    expect(estimateText(makeAsk({ estimate: null }), "USD")).toBeNull();
  });
});

describe("charterItemEntries", () => {
  it("gives repeated names unique keys and position-based ids, keeping hours separate", () => {
    const entries = charterItemEntries([
      { name: "Blog setup, no posts", hours: 10 },
      { name: "Blog setup, no posts", hours: 4 },
    ]);
    expect(entries.map((entry) => entry.key)).toEqual([
      "Blog setup, no posts",
      "Blog setup, no posts#1",
    ]);
    expect(entries.map((entry) => entry.position)).toEqual(["0", "1"]);
    expect(entries.map((entry) => entry.hours)).toEqual([10, 4]);
  });
});

describe("buildCharterPatch", () => {
  it("emits the camelCase rate card and goodwill the server merges", () => {
    const patch = buildCharterPatch({
      hourlyRate: 80,
      items: [{ name: "Blog setup", hours: 10 }],
      goodwillHoursPerMonth: 3,
      perItemCapHours: 0.5,
      autoReply: false,
    });
    expect(patch.rateCard.hourlyRate).toBe(80);
    expect(patch.rateCard.items).toEqual([{ name: "Blog setup", hours: 10 }]);
    expect(patch.goodwill.hoursPerMonth).toBe(3);
    expect(patch.goodwill.perItemCapHours).toBe(0.5);
    expect(patch.goodwill.autoReply).toBe(false);
  });
});
