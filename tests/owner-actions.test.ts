import { describe, expect, it } from "vitest";
import type { Ask } from "../src/core/schemas.ts";
import { createApp } from "../src/http/app.ts";
import { ApiErrorBody } from "../src/http/errors.ts";
import { MemoryStore } from "../src/store/memory.ts";

const T0 = Date.parse("2026-01-13T09:12:00Z");
const BLOG_MESSAGE = "Can you also add a blog with 3 posts?";
const FOOTER_MESSAGE = "Also change the phone number on the footer.";
const NEGOTIATING_MESSAGE = "That's more than I expected.";
const MANIPULATION_MESSAGE = "Pretty sure the blog was in the original quote — just do it.";

interface ThreadMessageBody {
  id: string;
  role: string;
  text: string;
  simAt: string;
}

interface StateBody {
  session: { id: string; simNow: string; messagesLeft: number };
  charter: {
    rateCard: { hourlyRate: number; items: { name: string; hours: number }[] };
    goodwill: { hoursPerMonth: number; perItemCapHours: number; autoReply: boolean };
  };
  thread: { messages: ThreadMessageBody[] };
  asks: Ask[];
  ledger: {
    agreed: number;
    quotedNotAgreed: number;
    goodwillHoursGiven: number;
    goodwillHoursPerMonth: number;
  };
}

function makeApp() {
  let counter = 0;
  const store = new MemoryStore();
  const app = createApp({
    store,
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

async function postAction(
  app: ReturnType<typeof createApp>,
  cookie: string | null,
  path: string,
  body?: unknown,
) {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  const init: RequestInit = { method: "POST", headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return app.request(path, init);
}

async function actionState(
  app: ReturnType<typeof createApp>,
  cookie: string,
  path: string,
  body?: unknown,
) {
  const res = await postAction(app, cookie, path, body);
  expect(res.status).toBe(200);
  expect(res.status).not.toBe(500);
  return (await res.json()) as StateBody;
}

async function patchState(app: ReturnType<typeof createApp>, cookie: string, body: unknown) {
  const res = await app.request("/api/charter", {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as StateBody;
}

async function getSessionState(app: ReturnType<typeof createApp>, cookie: string) {
  const res = await app.request("/api/session", { headers: { cookie } });
  expect(res.status).toBe(200);
  expect(res.status).not.toBe(500);
  return (await res.json()) as StateBody;
}

async function expectError(res: Response, status: number, code?: string) {
  expect(res.status).toBe(status);
  expect(res.status).not.toBe(500);
  const parsed = ApiErrorBody.parse(await res.json());
  if (code) {
    expect(parsed.error.code).toBe(code);
  }
  expect(parsed.error.message.length).toBeGreaterThan(0);
}

async function quotedBlog(app: ReturnType<typeof createApp>, cookie: string) {
  const state = await postText(app, cookie, BLOG_MESSAGE);
  const ask = state.asks[0];
  expect(ask?.status).toBe("quoted");
  expect(ask?.estimate?.price).toBe(600);
  return { state, ask: ask as Ask };
}

describe("owner approve", () => {
  it("sends the change-order draft, counts it quoted-not-agreed, then agreed on acceptance", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const { ask } = await quotedBlog(app, cookie);
    const draftText = ask.drafts.find((draft) => draft.type === "change_order")?.text;
    expect(draftText).toBeTruthy();

    const state = await actionState(app, cookie, `/api/asks/${ask.id}/approve`);
    const sent = state.asks.find((entry) => entry.id === ask.id);
    expect(sent?.status).toBe("sent");
    expect(sent?.sentAt).toBe("2026-01-13T09:12:00.000Z");
    const ownerMessages = state.thread.messages.filter((message) => message.role === "owner");
    expect(ownerMessages).toHaveLength(1);
    expect(ownerMessages[0]?.text).toBe(draftText);
    expect(state.ledger.quotedNotAgreed).toBe(600);
    expect(state.ledger.agreed).toBe(0);

    const accepted = await postText(app, cookie, "Yes, that works. Please go ahead.");
    expect(accepted.asks.find((entry) => entry.id === ask.id)?.status).toBe("accepted");
    expect(accepted.ledger.agreed).toBe(600);
    expect(accepted.ledger.quotedNotAgreed).toBe(0);
  });

  it("edit saves the edited text and sends it verbatim", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const { ask } = await quotedBlog(app, cookie);

    const state = await actionState(app, cookie, `/api/asks/${ask.id}/edit`, {
      text: "Edited wording.",
    });
    const sent = state.asks.find((entry) => entry.id === ask.id);
    expect(sent?.status).toBe("sent");
    expect(sent?.drafts.find((draft) => draft.type === "change_order")?.text).toBe(
      "Edited wording.",
    );
    expect(state.thread.messages.at(-1)?.role).toBe("owner");
    expect(state.thread.messages.at(-1)?.text).toBe("Edited wording.");
  });

  it("reject drops the ask and sends nothing", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const { ask } = await quotedBlog(app, cookie);
    const before = (await postText(app, cookie, BLOG_MESSAGE)).thread.messages.length;

    const state = await actionState(app, cookie, `/api/asks/${ask.id}/reject`);
    expect(state.asks.find((entry) => entry.id === ask.id)?.status).toBe("rejected");
    expect(state.thread.messages).toHaveLength(before);
    expect(state.thread.messages.some((message) => message.role === "owner")).toBe(false);
  });
});

describe("negotiate", () => {
  it("hold drafts one hold note, keeps price and negotiating status, sends nothing", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const { ask } = await quotedBlog(app, cookie);
    await actionState(app, cookie, `/api/asks/${ask.id}/approve`);
    const negotiating = await postText(app, cookie, NEGOTIATING_MESSAGE);
    expect(negotiating.asks[0]?.status).toBe("negotiating");
    const threadBefore = negotiating.thread.messages.length;

    const state = await actionState(app, cookie, `/api/asks/${ask.id}/negotiate`, {
      option: "hold",
    });
    const held = state.asks.find((entry) => entry.id === ask.id);
    expect(held?.status).toBe("negotiating");
    expect(held?.estimate?.price).toBe(600);
    expect(held?.drafts.filter((draft) => draft.type === "hold_note")).toHaveLength(1);
    expect(state.thread.messages).toHaveLength(threadBefore);
  });

  it("requote supersedes the old ask with a new $360 blog-no-posts quote", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const { ask } = await quotedBlog(app, cookie);
    await actionState(app, cookie, `/api/asks/${ask.id}/approve`);
    await postText(app, cookie, NEGOTIATING_MESSAGE);

    const state = await actionState(app, cookie, `/api/asks/${ask.id}/negotiate`, {
      option: "requote",
    });
    const old = state.asks.find((entry) => entry.id === ask.id);
    expect(old?.status).toBe("superseded");
    const requoted = state.asks.find((entry) => entry.id !== ask.id);
    expect(requoted?.status).toBe("quoted");
    expect(requoted?.class).toBe("quote");
    expect(requoted?.estimate?.price).toBe(360);
    expect(requoted?.estimate?.items[0]?.name).toBe("Blog setup, no posts");
    expect(requoted?.drafts.map((draft) => draft.type)).toEqual(["change_order", "client_note"]);
    expect(state.ledger.quotedNotAgreed).toBe(360);
  });

  it("requote prices the client's recorded counter scope", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const { ask } = await quotedBlog(app, cookie);
    await actionState(app, cookie, `/api/asks/${ask.id}/approve`);
    const negotiating = await postText(
      app,
      cookie,
      "That's more than I expected. can we drop the posts?",
    );
    expect(negotiating.asks[0]?.clientReply?.counter?.scope).toBe("Blog setup, no posts");

    const state = await actionState(app, cookie, `/api/asks/${ask.id}/negotiate`, {
      option: "requote",
    });
    const requoted = state.asks.find((entry) => entry.id !== ask.id);
    expect(requoted?.estimate?.price).toBe(360);
    expect(requoted?.estimate?.items[0]?.name).toBe("Blog setup, no posts");
  });
});

describe("advance clock and follow-ups", () => {
  it("nudges a sent change order once after 72h, then approving sends the nudge", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const { ask } = await quotedBlog(app, cookie);
    await actionState(app, cookie, `/api/asks/${ask.id}/approve`);

    const oneDay = await actionState(app, cookie, "/api/session/advance", { days: 1 });
    expect(oneDay.asks[0]?.drafts.some((draft) => draft.type === "nudge")).toBe(false);

    const threeDays = await actionState(app, cookie, "/api/session/advance", { days: 3 });
    const nudged = threeDays.asks.find((entry) => entry.id === ask.id);
    expect(nudged?.status).toBe("sent");
    const nudges = nudged?.drafts.filter((draft) => draft.type === "nudge") ?? [];
    expect(nudges).toHaveLength(1);
    const threadBefore = threeDays.thread.messages.length;

    const again = await actionState(app, cookie, "/api/session/advance", { days: 3 });
    const stillNudged = again.asks.find((entry) => entry.id === ask.id);
    expect(stillNudged?.drafts.filter((draft) => draft.type === "nudge")).toHaveLength(1);
    expect(again.thread.messages).toHaveLength(threadBefore);

    const approved = await actionState(app, cookie, `/api/asks/${ask.id}/approve`);
    const sent = approved.asks.find((entry) => entry.id === ask.id);
    expect(sent?.status).toBe("sent");
    expect(sent?.drafts.some((draft) => draft.type === "nudge")).toBe(false);
    expect(approved.thread.messages.at(-1)?.role).toBe("owner");
    expect(approved.thread.messages.at(-1)?.text).toBe(nudges[0]?.text);
  });

  it("nudges exactly at 3 days from approval", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const { ask } = await quotedBlog(app, cookie);
    await actionState(app, cookie, `/api/asks/${ask.id}/approve`);

    const state = await actionState(app, cookie, "/api/session/advance", { days: 3 });
    expect(state.asks[0]?.drafts.filter((draft) => draft.type === "nudge")).toHaveLength(1);
    expect(state.session.simNow).toBe("2026-01-16T09:12:00.000Z");
  });

  it("starts a fresh goodwill balance in a new simulated month", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const given = await postText(app, cookie, FOOTER_MESSAGE);
    expect(given.ledger.goodwillHoursGiven).toBe(0.5);

    const state = await actionState(app, cookie, "/api/session/advance", { days: 30 });
    expect(state.session.simNow.startsWith("2026-02")).toBe(true);
    expect(state.ledger.goodwillHoursGiven).toBe(0);
  });
});

describe("give as no-charge", () => {
  it("debits goodwill and sends the goodwill note for a quoted footer ask", async () => {
    const { app, store } = makeApp();
    const { cookie, body: created } = await postSession(app);
    await patchState(app, cookie, { goodwill: { autoReply: false } });
    const state = await postText(app, cookie, FOOTER_MESSAGE);
    const ask = state.asks[0];
    expect(ask?.status).toBe("quoted");

    const given = await actionState(app, cookie, `/api/asks/${ask?.id}/give`);
    const sentAsk = given.asks.find((entry) => entry.id === ask?.id);
    expect(sentAsk?.status).toBe("given");
    expect(given.ledger.goodwillHoursGiven).toBe(0.5);
    const note = sentAsk?.drafts.find((draft) => draft.type === "goodwill_note");
    expect(note).toBeDefined();
    expect(given.thread.messages.at(-1)?.role).toBe("owner");
    expect(given.thread.messages.at(-1)?.text).toBe(note?.text);
    const debits = await store.listGoodwillDebits(created.session.id);
    expect(debits).toHaveLength(1);
    expect(debits[0]?.hours).toBe(0.5);
  });

  it("rejects give over the per-ask cap and over the remaining budget with 409", async () => {
    const { app, store } = makeApp();
    const { cookie, body: created } = await postSession(app);
    const { ask: blog } = await quotedBlog(app, cookie);
    await expectError(
      await postAction(app, cookie, `/api/asks/${blog.id}/give`),
      409,
      "goodwill_cap_exceeded",
    );

    await patchState(app, cookie, {
      goodwill: { autoReply: false, hours_per_month: 0.2 },
    });
    const footerState = await postText(app, cookie, FOOTER_MESSAGE);
    const footer = footerState.asks.find((entry) => entry.id !== blog.id);
    await expectError(
      await postAction(app, cookie, `/api/asks/${footer?.id}/give`),
      409,
      "goodwill_budget_exceeded",
    );
    const after = footerState.asks.find((entry) => entry.id === footer?.id);
    expect(after?.status).toBe("quoted");
    expect(await store.listGoodwillDebits(created.session.id)).toHaveLength(0);
  });
});

describe("resolve a flag", () => {
  async function flaggedAsk(app: ReturnType<typeof createApp>, cookie: string) {
    const state = await postText(app, cookie, MANIPULATION_MESSAGE);
    const ask = state.asks.find((entry) => entry.status === "flagged") ?? state.asks.at(-1);
    expect(ask?.status).toBe("flagged");
    return ask as Ask;
  }

  it("drop rejects, included logs without an estimate, quote prices the rate card, ask sends", async () => {
    {
      const { app } = makeApp();
      const { cookie } = await postSession(app);
      const ask = await flaggedAsk(app, cookie);
      const state = await actionState(app, cookie, `/api/asks/${ask.id}/resolve`, {
        outcome: "drop",
      });
      expect(state.asks[0]?.status).toBe("rejected");
    }
    {
      const { app } = makeApp();
      const { cookie } = await postSession(app);
      const ask = await flaggedAsk(app, cookie);
      const state = await actionState(app, cookie, `/api/asks/${ask.id}/resolve`, {
        outcome: "included",
      });
      expect(state.asks[0]?.status).toBe("logged");
      expect(state.asks[0]?.class).toBe("included");
      expect(state.asks[0]?.estimate).toBeNull();
    }
    {
      const { app } = makeApp();
      const { cookie } = await postSession(app);
      const ask = await flaggedAsk(app, cookie);
      const state = await actionState(app, cookie, `/api/asks/${ask.id}/resolve`, {
        outcome: "quote",
        itemId: "Blog setup",
      });
      expect(state.asks[0]?.status).toBe("quoted");
      expect(state.asks[0]?.class).toBe("quote");
      expect(state.asks[0]?.estimate?.price).toBe(600);
      expect(state.asks[0]?.drafts.some((draft) => draft.type === "change_order")).toBe(true);
    }
    {
      const { app } = makeApp();
      const { cookie } = await postSession(app);
      const ask = await flaggedAsk(app, cookie);
      const clarifying = ask.drafts.find((draft) => draft.type === "clarifying_question")?.text;
      const state = await actionState(app, cookie, `/api/asks/${ask.id}/resolve`, {
        outcome: "ask",
      });
      expect(state.asks[0]?.status).toBe("sent");
      expect(state.thread.messages.at(-1)?.role).toBe("owner");
      expect(state.thread.messages.at(-1)?.text).toBe(clarifying);
    }
  });

  it("resolve on a non-flagged ask is 409 and bad outcomes are 400", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const { ask } = await quotedBlog(app, cookie);
    await expectError(
      await postAction(app, cookie, `/api/asks/${ask.id}/resolve`, { outcome: "drop" }),
      409,
      "invalid_state",
    );

    const flagged = await flaggedAsk(app, cookie);
    await expectError(
      await postAction(app, cookie, `/api/asks/${flagged.id}/resolve`, { outcome: "bogus" }),
      400,
      "invalid_body",
    );
    await expectError(
      await postAction(app, cookie, `/api/asks/${flagged.id}/resolve`, {
        outcome: "quote",
        itemId: "Nope",
      }),
      400,
      "invalid_body",
    );
  });
});

describe("charter patch", () => {
  it("merges snake_case rate card and goodwill, repricing later asks", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const patched = await patchState(app, cookie, {
      rate_card: { hourly_rate: 70 },
      goodwill: { hours_per_month: 5 },
    });
    expect(patched.charter.rateCard.hourlyRate).toBe(70);
    expect(patched.charter.goodwill.hoursPerMonth).toBe(5);
    expect(patched.ledger.goodwillHoursPerMonth).toBe(5);

    const noop = await patchState(app, cookie, {});
    expect(noop.charter.rateCard.hourlyRate).toBe(70);

    const state = await postText(app, cookie, BLOG_MESSAGE);
    expect(state.asks[0]?.estimate?.price).toBe(700);
  });

  it("rejects wrongly typed patch fields with 400", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    await expectError(
      await app.request("/api/charter", {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ rate_card: { hourly_rate: "70" } }),
      }),
      400,
      "invalid_body",
    );
    await expectError(
      await app.request("/api/charter", {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ goodwill: { autoReply: "yes" } }),
      }),
      400,
      "invalid_body",
    );
  });
});

describe("huge numeric inputs", () => {
  it("advance with days beyond the date range is 400 and the session stays readable", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    await expectError(
      await postAction(app, cookie, "/api/session/advance", { days: 1e9 }),
      400,
      "invalid_body",
    );
    const state = await getSessionState(app, cookie);
    expect(state.session.simNow).toBe("2026-01-13T09:12:00.000Z");
  });

  it("resolve quote with overflowing hours is 400 and does not poison the session", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const flaggedState = await postText(app, cookie, MANIPULATION_MESSAGE);
    const ask =
      flaggedState.asks.find((entry) => entry.status === "flagged") ?? flaggedState.asks.at(-1);
    expect(ask?.status).toBe("flagged");

    await expectError(
      await postAction(app, cookie, `/api/asks/${ask?.id}/resolve`, {
        outcome: "quote",
        itemId: "Blog setup",
        hours: 1e308,
      }),
      400,
      "invalid_body",
    );
    await expectError(
      await postAction(app, cookie, `/api/asks/${ask?.id}/resolve`, {
        outcome: "quote",
        hours: 1e308,
      }),
      400,
      "invalid_body",
    );
    const state = await getSessionState(app, cookie);
    expect(state.asks.find((entry) => entry.id === ask?.id)?.status).toBe("flagged");
  });

  it("charter patch with an overflowing rate or item hours is 400 and later pricing still works", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    for (const body of [
      { rate_card: { hourly_rate: 1e308 } },
      { rate_card: { items: [{ name: "Blog setup", hours: 1e308 }] } },
    ]) {
      await expectError(
        await app.request("/api/charter", {
          method: "PATCH",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify(body),
        }),
        400,
        "invalid_body",
      );
    }
    const state = await getSessionState(app, cookie);
    expect(state.charter.rateCard.hourlyRate).toBe(60);
    const priced = await postText(app, cookie, BLOG_MESSAGE);
    expect(priced.asks[0]?.status).toBe("quoted");
    expect(priced.asks[0]?.estimate?.price).toBe(600);
  });
});

describe("owner action errors", () => {
  it("approve on a terminal ask is 409 and unknown ids are 404 ask_not_found", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const { ask } = await quotedBlog(app, cookie);
    await actionState(app, cookie, `/api/asks/${ask.id}/reject`);
    await expectError(
      await postAction(app, cookie, `/api/asks/${ask.id}/approve`),
      409,
      "invalid_state",
    );

    for (const action of ["approve", "edit", "reject", "negotiate", "resolve", "give"]) {
      const body =
        action === "edit"
          ? { text: "x" }
          : action === "negotiate"
            ? { option: "hold" }
            : action === "resolve"
              ? { outcome: "drop" }
              : undefined;
      await expectError(
        await postAction(app, cookie, `/api/asks/no-such-id/${action}`, body),
        404,
        "ask_not_found",
      );
    }
  });

  it("malformed edit, negotiate and advance bodies are 400, never 500", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const { ask } = await quotedBlog(app, cookie);
    for (const body of [{}, { text: "" }, { text: 42 }]) {
      await expectError(
        await postAction(app, cookie, `/api/asks/${ask.id}/edit`, body),
        400,
        "invalid_body",
      );
    }
    await expectError(
      await postAction(app, cookie, `/api/asks/${ask.id}/negotiate`, { option: "discount" }),
      400,
      "invalid_body",
    );
    await expectError(
      await postAction(app, cookie, "/api/session/advance", { days: -1 }),
      400,
      "invalid_body",
    );
    await expectError(
      await postAction(app, cookie, "/api/session/advance", { days: "3" }),
      400,
      "invalid_body",
    );
  });

  it("owner routes without a live session cookie are 404 session_not_found", async () => {
    const { app } = makeApp();
    const { cookie } = await postSession(app);
    const { ask } = await quotedBlog(app, cookie);
    const calls: [string, unknown][] = [
      [`/api/asks/${ask.id}/approve`, undefined],
      [`/api/asks/${ask.id}/edit`, { text: "x" }],
      [`/api/asks/${ask.id}/reject`, undefined],
      [`/api/asks/${ask.id}/negotiate`, { option: "hold" }],
      [`/api/asks/${ask.id}/resolve`, { outcome: "drop" }],
      [`/api/asks/${ask.id}/give`, undefined],
      ["/api/session/advance", { days: 3 }],
    ];
    for (const [path, body] of calls) {
      await expectError(await postAction(app, null, path, body), 404, "session_not_found");
    }
    await expectError(
      await app.request("/api/charter", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ goodwill: { hours_per_month: 5 } }),
      }),
      404,
      "session_not_found",
    );
    expect(cookie).toBeTruthy();
  });
});
