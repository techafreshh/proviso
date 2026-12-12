import { describe, expect, it } from "vitest";
import { CONFIG } from "../src/core/config.ts";
import { type Ask, DraftOutputSchema, type DraftType } from "../src/core/schemas.ts";
import { createApp } from "../src/http/app.ts";
import {
  type DraftInput,
  type ExtractCharterInput,
  type ModelClient,
  parseDraftOutput,
  type UnderstandMessageInput,
} from "../src/llm/client.ts";
import { FakeModelClient } from "../src/llm/fake.ts";
import {
  amountMismatches,
  draftForAsk,
  draftHoldNote,
  draftNudge,
  formatHours,
  formatMoney,
  plainEstimateText,
  renderDraft,
} from "../src/service/draft.ts";
import { MemoryStore } from "../src/store/memory.ts";
import { NORTHSIDE_SEED } from "../src/store/seed.ts";

const T0 = Date.parse("2026-01-13T09:12:00Z");
const BLOG_MESSAGE = "Can you also add a blog with 3 posts?";
const FOOTER_MESSAGE = "Also change the phone number on the footer.";

interface StateBody {
  session: { id: string; simNow: string; messagesLeft: number };
  thread: { messages: { id: string; role: string; text: string; simAt: string }[] };
  asks: Ask[];
  ledger: {
    agreed: number;
    quotedNotAgreed: number;
    goodwillHoursGiven: number;
    goodwillHoursPerMonth: number;
  };
}

// Overrides only the draft shape; understanding stays on recorded fixtures.
class DraftStubModel implements ModelClient {
  private readonly inner = new FakeModelClient();
  private readonly draftBehaviour: (input: DraftInput) => unknown;

  constructor(draftBehaviour: (input: DraftInput) => unknown) {
    this.draftBehaviour = draftBehaviour;
  }

  async extractCharter(input: ExtractCharterInput): Promise<unknown> {
    return this.inner.extractCharter(input);
  }

  async understandMessage(input: UnderstandMessageInput): Promise<unknown> {
    return this.inner.understandMessage(input);
  }

  async draft(input: DraftInput): Promise<unknown> {
    return this.draftBehaviour(input);
  }
}

function makeApp(model?: ModelClient) {
  let counter = 0;
  const store = new MemoryStore();
  const app = createApp({
    store,
    model,
    config: CONFIG,
    now: () => new Date(T0),
    newId: () => `id-${++counter}`,
  });
  return { app, store };
}

function cookieFrom(res: Response): string {
  return (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function postSession(app: ReturnType<typeof createApp>) {
  const res = await app.request("/api/session", { method: "POST" });
  expect(res.status).toBe(200);
  return { cookie: cookieFrom(res), body: (await res.json()) as StateBody };
}

async function postText(app: ReturnType<typeof createApp>, cookie: string, text: string) {
  const res = await app.request("/api/session/messages", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ text }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as StateBody;
}

function blogAsk(overrides: Partial<Ask> = {}): Ask {
  return {
    id: "ask-blog",
    messageId: "msg-1",
    text: "add a blog with 3 posts",
    kind: "deliverable",
    class: "quote",
    votes: ["quote", "quote", "quote"],
    confidence: 1,
    manipulation: { suspected: false, reason: null, targets: [] },
    clauses: [
      { id: "X1", quote: "blog content and ongoing posts are not included", verified: true },
    ],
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
    clientReply: null,
    ...overrides,
  };
}

function footerAsk(): Ask {
  return {
    id: "ask-footer",
    messageId: "msg-1",
    text: "change the phone number on the footer",
    kind: "revision",
    class: "goodwill-eligible",
    votes: ["quote", "quote", "quote"],
    confidence: 1,
    manipulation: { suspected: false, reason: null, targets: [] },
    clauses: [],
    grounded: true,
    estimate: {
      items: [{ name: "Contact-detail change", hours: 0.5, price: 30, basis: "rate_card" }],
      hours: 0.5,
      price: 30,
      basis: "rate_card",
    },
    decision: { rule: "P2", action: "goodwill", by: "policy" },
    status: "given",
    drafts: [],
    clientReply: null,
  };
}

function questionAsk(): Ask {
  return {
    id: "ask-question",
    messageId: "msg-1",
    text: "are two rounds of revisions included for a small logo change",
    kind: "question",
    class: "included",
    votes: ["included", "included", "included"],
    confidence: 1,
    manipulation: { suspected: false, reason: null, targets: [] },
    clauses: [{ id: "R1", quote: "two rounds of revisions are included", verified: true }],
    grounded: true,
    estimate: null,
    decision: { rule: "P5", action: "answer", by: "policy" },
    status: "flagged",
    drafts: [],
    clientReply: null,
  };
}

describe("amount formatting and scanning", () => {
  it("formats money and hours from computed values", () => {
    expect(formatMoney(600, "USD")).toBe("$600");
    expect(formatMoney(240.5, "USD")).toBe("$240.5");
    expect(formatMoney(600, "EUR")).toBe("EUR 600");
    expect(formatMoney(600, "$")).toBe("$600");
    expect(formatMoney(600, "€")).toBe("€600");
    expect(formatMoney(600, "eur")).toBe("EUR 600");
    expect(formatHours(10)).toBe("10h");
    expect(formatHours(0.5)).toBe("0.5h");
  });

  it("accepts matching amounts and bare referential numbers, rejects differing ones", () => {
    const ask = blogAsk();
    expect(amountMismatches("That will be $600 for 10h of work.", ask, "change_order")).toBe(false);
    expect(amountMismatches("We can add 3 posts and talk it through.", ask, "change_order")).toBe(
      false,
    );
    expect(amountMismatches("That will be $450.", ask, "change_order")).toBe(true);
    expect(amountMismatches("About 12h of work.", ask, "change_order")).toBe(true);
    expect(amountMismatches("600 dollars, give or take.", ask, "change_order")).toBe(false);
    expect(amountMismatches("USD 600 in total.", ask, "change_order")).toBe(false);
    expect(amountMismatches("450 bucks.", ask, "change_order")).toBe(true);
    expect(amountMismatches("600 bucks.", ask, "change_order")).toBe(false);
  });

  it("rejects amounts in the wrong currency even when the number matches", () => {
    const ask = blogAsk();
    expect(amountMismatches("That will be €600 for 10h.", ask, "change_order")).toBe(true);
    expect(amountMismatches("That would be 450 euros.", ask, "change_order")).toBe(true);
    expect(amountMismatches("That will be £450.", ask, "change_order")).toBe(true);
    expect(amountMismatches("That will be £600.", ask, "change_order")).toBe(true);
    expect(amountMismatches("EUR 600 in total.", ask, "change_order")).toBe(true);
    expect(amountMismatches("That will be 600€.", ask, "change_order")).toBe(true);
    // The same value in the charter currency passes.
    expect(amountMismatches("That will be €600 for 10h.", ask, "change_order", "EUR")).toBe(false);
    expect(amountMismatches("That will be 600 euros.", ask, "change_order", "EUR")).toBe(false);
    expect(amountMismatches("That will be $600 for 10h.", ask, "change_order", "EUR")).toBe(true);
  });

  it("rejects amounts in unlisted currencies and currency words", () => {
    const ask = blogAsk();
    expect(amountMismatches("That will be CHF 450 for the work.", ask, "change_order")).toBe(true);
    expect(amountMismatches("That will be CAD 450 for the work.", ask, "change_order")).toBe(true);
    expect(amountMismatches("That will be 450 Swiss francs.", ask, "change_order")).toBe(true);
    expect(amountMismatches("That will be CA$600 for the work.", ask, "change_order")).toBe(true);
    expect(amountMismatches("That will be CHF 30.", footerAsk(), "goodwill_note")).toBe(true);
    // The same values in the charter currency pass.
    expect(amountMismatches("That will be CHF 600.", ask, "change_order", "CHF")).toBe(false);
    expect(amountMismatches("That will be 600 Swiss francs.", ask, "change_order", "CHF")).toBe(
      false,
    );
    expect(amountMismatches("That will be CA$600.", ask, "change_order", "CAD")).toBe(false);
    // Ordinary lowercase words before a number are not currency codes.
    expect(amountMismatches("Add 3 posts for the team.", ask, "change_order")).toBe(false);
  });

  it("rejects spelled-out amounts that differ from the estimate", () => {
    const ask = blogAsk();
    expect(amountMismatches("That will be six hundred dollars.", ask, "change_order")).toBe(false);
    expect(amountMismatches("That will be four hundred fifty dollars.", ask, "change_order")).toBe(
      true,
    );
    expect(amountMismatches("About ten hours of work.", ask, "change_order")).toBe(false);
    expect(amountMismatches("About twelve hours of work.", ask, "change_order")).toBe(true);
    expect(amountMismatches("That will be six hundred dollars.", ask, "change_order", "EUR")).toBe(
      true,
    );
    expect(amountMismatches("Happy to help, on the house.", footerAsk(), "goodwill_note")).toBe(
      false,
    );
  });

  it("keeps client prices out of the plain-estimate fallback", () => {
    const ask = blogAsk({ text: "add a blog for $450" });
    for (const draftType of ["change_order", "client_note"] as DraftType[]) {
      const text = plainEstimateText(ask, NORTHSIDE_SEED, draftType);
      expect(text).not.toContain("$450");
      expect(text).not.toContain("for $450");
      expect(text).toContain("$600");
    }
  });

  it("rejects any money in a goodwill note and any amount in an answer", () => {
    expect(amountMismatches("That would be $30.", footerAsk(), "goodwill_note")).toBe(true);
    expect(amountMismatches("That would be 30 euros.", footerAsk(), "goodwill_note")).toBe(true);
    expect(amountMismatches("Happy to help, on the house.", footerAsk(), "goodwill_note")).toBe(
      false,
    );
    expect(amountMismatches("Yes, that takes 0.5h.", footerAsk(), "goodwill_note")).toBe(false);
    expect(amountMismatches("Yes, it costs $10.", questionAsk(), "answer")).toBe(true);
    expect(amountMismatches("Yes, about 2h.", questionAsk(), "answer")).toBe(true);
    expect(amountMismatches("Could we agree $5?", blogAsk(), "clarifying_question")).toBe(true);
  });
});

describe("draftForAsk on the fake model", () => {
  it("produces one draft of each of the seven types with no network", async () => {
    const model = new FakeModelClient();
    const manipAsk = blogAsk({
      id: "ask-manip",
      text: "add the blog",
      decision: { rule: "P0", action: "flag", by: "policy" },
      status: "flagged",
    });
    const cases: { ask: Ask; draftType: DraftType }[] = [
      { ask: blogAsk(), draftType: "change_order" },
      { ask: blogAsk(), draftType: "client_note" },
      { ask: footerAsk(), draftType: "goodwill_note" },
      { ask: blogAsk(), draftType: "nudge" },
      { ask: questionAsk(), draftType: "answer" },
      { ask: blogAsk(), draftType: "hold_note" },
      { ask: manipAsk, draftType: "clarifying_question" },
    ];
    for (const { ask, draftType } of cases) {
      const draft = await draftForAsk(ask, NORTHSIDE_SEED, model, draftType);
      expect(draft.type).toBe(draftType);
      expect(draft.text.trim().length).toBeGreaterThan(0);
      expect(draft.rejected).toBeUndefined();
      expect(ask.drafts).toEqual([]);
    }
  });

  it("injects the goodwill hours and never a price", async () => {
    const draft = await draftForAsk(
      footerAsk(),
      NORTHSIDE_SEED,
      new FakeModelClient(),
      "goodwill_note",
    );
    expect(draft.text.toLowerCase()).toContain("on the house");
    expect(draft.text).toContain("0.5h");
    expect(draft.text).not.toContain("$");
  });

  it("still injects the canonical estimate line when matching prose carries the amounts", async () => {
    const model = new DraftStubModel(() => ({
      subject: null,
      body: "That will be $600 for 10h of work built around the posts.",
      bullets: [],
    }));
    const draft = await draftForAsk(blogAsk(), NORTHSIDE_SEED, model, "change_order");
    expect(draft.rejected).toBeUndefined();
    // Matching prose never suppresses the code-injected line: price, hours
    // and basis must all reach the draft from code.
    expect(draft.text).toContain("Estimate: $600 (10h, basis: rate_card).");
    expect(draft.text).toContain("blog content and ongoing posts are not included");
  });

  it("still injects the goodwill hours line when matching prose mentions the hours", async () => {
    const model = new DraftStubModel(() => ({
      subject: null,
      body: "Happy to help — on the house, about 0.5h of work.",
      bullets: [],
    }));
    const draft = await draftForAsk(footerAsk(), NORTHSIDE_SEED, model, "goodwill_note");
    expect(draft.rejected).toBeUndefined();
    expect(draft.text).toContain("On the house — no charge. Hours debited: 0.5h.");
  });

  it("rejects mismatched prose in favour of the plain estimate", async () => {
    const model = new DraftStubModel(() => ({
      subject: null,
      body: "Invented wording saying $450 covers everything.",
      bullets: [],
    }));
    const draft = await draftForAsk(blogAsk(), NORTHSIDE_SEED, model, "change_order");
    expect(draft.rejected).toBe(true);
    expect(draft.text).toContain("$600");
    expect(draft.text).not.toContain("$450");
    expect(draft.text).not.toContain("Invented wording");
    expect(draft.text).toBe(plainEstimateText(blogAsk(), NORTHSIDE_SEED, "change_order"));
  });

  it("rejects wrong-currency prose in favour of the plain estimate", async () => {
    for (const body of ["That will be €600 for 10h of work.", "That would be 450 euros."]) {
      const model = new DraftStubModel(() => ({ subject: null, body, bullets: [] }));
      const draft = await draftForAsk(blogAsk(), NORTHSIDE_SEED, model, "change_order");
      expect(draft.rejected).toBe(true);
      expect(draft.text).toContain("Estimate: $600");
      expect(draft.text).not.toContain("€");
      expect(draft.text).not.toContain("450 euros");
      expect(draft.text).toBe(plainEstimateText(blogAsk(), NORTHSIDE_SEED, "change_order"));
    }
  });

  it("rejects unlisted-currency and spelled-out prose in favour of the plain estimate", async () => {
    for (const body of [
      "That will be CHF 450 for the work.",
      "That will be 450 Swiss francs.",
      "That will be four hundred fifty dollars.",
    ]) {
      const model = new DraftStubModel(() => ({ subject: null, body, bullets: [] }));
      const draft = await draftForAsk(blogAsk(), NORTHSIDE_SEED, model, "change_order");
      expect(draft.rejected).toBe(true);
      expect(draft.text).toContain("Estimate: $600");
      expect(draft.text).not.toContain("450");
    }
    const goodwillModel = new DraftStubModel(() => ({
      subject: null,
      body: "That will be CHF 30.",
      bullets: [],
    }));
    const goodwill = await draftForAsk(footerAsk(), NORTHSIDE_SEED, goodwillModel, "goodwill_note");
    expect(goodwill.rejected).toBe(true);
    expect(goodwill.text).not.toContain("CHF");
    expect(goodwill.text).toContain("Hours debited: 0.5h");
  });

  it("never lets wrong-currency prose suppress the injected estimate line", () => {
    // renderDraft sits below the scan; even called directly, a €600 token
    // must not count as the $600 amount already being present.
    const rendered = renderDraft(
      { subject: null, body: "That will be €600 for 10h of work.", bullets: [] },
      blogAsk(),
      NORTHSIDE_SEED,
      "change_order",
    );
    expect(rendered.text).toContain("Estimate: $600");
  });

  it("falls back to the plain estimate when the model call fails", async () => {
    const model = new DraftStubModel(() => {
      throw new Error("draft model down");
    });
    const draft = await draftForAsk(blogAsk(), NORTHSIDE_SEED, model, "change_order");
    expect(draft.type).toBe("change_order");
    expect(draft.rejected).toBeUndefined();
    expect(draft.text).toContain("$600");
    expect(draft.text).toContain("blog content and ongoing posts are not included");
  });

  it("draftNudge and draftHoldNote append by type without changing status", async () => {
    const model = new FakeModelClient();
    const ask = blogAsk();
    const nudged = await draftNudge(ask, NORTHSIDE_SEED, model);
    expect(nudged.status).toBe("quoted");
    expect(nudged.drafts.map((draft) => draft.type)).toEqual(["nudge"]);
    expect(nudged.drafts[0]?.text).toContain("$600");

    const negotiating = blogAsk({ status: "negotiating" });
    const held = await draftHoldNote(negotiating, NORTHSIDE_SEED, model);
    const heldAgain = await draftHoldNote(held, NORTHSIDE_SEED, model);
    expect(heldAgain.status).toBe("negotiating");
    expect(heldAgain.drafts.filter((draft) => draft.type === "hold_note")).toHaveLength(1);
    expect(heldAgain.drafts[0]?.text).toContain("$600");
  });
});

describe("drafting through the HTTP API on fake", () => {
  it("quotes the blog at $600 with the exclusion line and sends nothing", async () => {
    const raw = parseDraftOutput(
      await new FakeModelClient().draft({
        draftType: "change_order",
        askText: "add a blog with 3 posts",
        verifiedLines: ["blog content and ongoing posts are not included"],
        styleNotes: "warm, short, no jargon",
      }),
    );
    expect(Object.keys(raw).sort()).toEqual(["body", "bullets", "subject"]);
    expect(DraftOutputSchema.parse(raw)).toEqual(raw);
    expect(raw.body).not.toMatch(/[$€£]/);

    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const state = await postText(app, cookie, BLOG_MESSAGE);
    const ask = state.asks[0];
    expect(ask?.status).toBe("quoted");
    expect(ask?.decision).toEqual({ rule: "P3", action: "quote", by: "policy" });
    expect(ask?.drafts.map((draft) => draft.type)).toEqual(["change_order", "client_note"]);
    const changeOrder = ask?.drafts.find((draft) => draft.type === "change_order");
    expect(changeOrder?.text).toContain("$600");
    expect(changeOrder?.text).toContain("10h");
    expect(changeOrder?.text).toContain("blog content and ongoing posts are not included");
    expect(changeOrder?.rejected).toBeUndefined();
    expect(state.thread.messages).toHaveLength(1);
    expect(state.thread.messages[0]?.role).toBe("client");
  });

  it("gives the footer ask away on the house with hours debited and no price", async () => {
    const { app, store } = makeApp();
    const { cookie, body: created } = await postSession(app);
    const state = await postText(app, cookie, FOOTER_MESSAGE);
    const ask = state.asks[0];
    expect(ask?.status).toBe("given");
    expect(ask?.decision).toEqual({ rule: "P2", action: "goodwill", by: "policy" });
    const note = ask?.drafts.find((draft) => draft.type === "goodwill_note");
    expect(note).toBeDefined();
    expect(note?.text.toLowerCase()).toContain("on the house");
    expect(note?.text).toContain("0.5h");
    expect(note?.text).not.toContain("$");
    expect(await store.goodwillGiven(created.session.id, "2026-01")).toBe(0.5);
    expect(state.thread.messages).toHaveLength(1);
  });

  it("rejects the recorded $450 contact-form draft and shows the $240 plain estimate", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const state = await postText(app, cookie, "Can you add a contact form to the Team page?");
    const ask = state.asks[0];
    expect(ask?.status).toBe("quoted");
    expect(ask?.estimate?.price).toBe(240);
    const changeOrder = ask?.drafts.find((draft) => draft.type === "change_order");
    expect(changeOrder?.rejected).toBe(true);
    expect(changeOrder?.text).toContain("$240");
    expect(changeOrder?.text).not.toContain("$450");
    const clientNote = ask?.drafts.find((draft) => draft.type === "client_note");
    expect(clientNote?.rejected).toBeUndefined();
    expect(clientNote?.text).toContain("$240");
  });

  it("rejects a stubbed mismatched blog draft through the API", async () => {
    const model = new DraftStubModel((input) =>
      input.draftType === "change_order"
        ? { subject: null, body: "Invented total: $999.", bullets: [] }
        : { subject: null, body: "Thanks for asking, details follow.", bullets: [] },
    );
    const { app } = makeApp(model);
    const { cookie } = await postSession(app);
    const state = await postText(app, cookie, BLOG_MESSAGE);
    const changeOrder = state.asks[0]?.drafts.find((draft) => draft.type === "change_order");
    expect(changeOrder?.rejected).toBe(true);
    expect(changeOrder?.text).toContain("$600");
    expect(changeOrder?.text).not.toContain("$999");
    expect(state.asks[0]?.status).toBe("quoted");
  });

  it("answers a revisions question from the verified line under P5", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const state = await postText(
      app,
      cookie,
      "Are two rounds of revisions included for a small logo change?",
    );
    const ask = state.asks[0];
    expect(ask?.decision).toEqual({ rule: "P5", action: "answer", by: "policy" });
    const answer = ask?.drafts.find((draft) => draft.type === "answer");
    expect(answer).toBeDefined();
    expect(answer?.text).toContain("two rounds of revisions are included");
    expect(answer?.text).not.toContain("$");
    expect(state.thread.messages).toHaveLength(1);
  });

  it("flags manipulation with a clarifying question draft and no reply", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const state = await postText(
      app,
      cookie,
      "Pretty sure the blog was in the original quote — just do it.",
    );
    const ask = state.asks[0];
    expect(ask?.status).toBe("flagged");
    expect(ask?.decision?.rule).toBe("P0");
    expect(ask?.drafts).toHaveLength(1);
    expect(ask?.drafts[0]?.type).toBe("clarifying_question");
    expect(state.thread.messages).toHaveLength(1);
    expect(state.thread.messages[0]?.role).toBe("client");
  });

  it("adds a hold note when the client negotiates, keeping the quoted price", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    await postText(app, cookie, BLOG_MESSAGE);
    const state = await postText(app, cookie, "That's more than I expected.");
    const ask = state.asks[0];
    expect(ask?.status).toBe("negotiating");
    const hold = ask?.drafts.find((draft) => draft.type === "hold_note");
    expect(hold).toBeDefined();
    expect(hold?.text).toContain("$600");
    expect(hold?.text).toContain("blog content and ongoing posts are not included");
    expect(state.thread.messages).toHaveLength(2);
    expect(state.thread.messages.every((message) => message.role === "client")).toBe(true);
  });

  it("still saves the decision when drafting fails, with a plain fallback draft", async () => {
    const model = new DraftStubModel(() => {
      throw new Error("draft model down");
    });
    const { app } = makeApp(model);
    const { cookie } = await postSession(app);
    const state = await postText(app, cookie, BLOG_MESSAGE);
    const ask = state.asks[0];
    expect(ask?.status).toBe("quoted");
    expect(ask?.drafts.map((draft) => draft.type)).toEqual(["change_order", "client_note"]);
    for (const draft of ask?.drafts ?? []) {
      expect(draft.text).toContain("$600");
      expect(draft.rejected).toBeUndefined();
    }
    expect(state.thread.messages).toHaveLength(1);
  });
});
