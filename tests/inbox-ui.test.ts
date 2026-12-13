import { describe, expect, it } from "vitest";
import { createApp } from "../src/http/app.ts";
import type { ModelClient } from "../src/llm/client.ts";
import { FakeModelClient } from "../src/llm/fake.ts";
import { MemoryStore } from "../src/store/memory.ts";
import {
  ApiClientError,
  advanceSession,
  createSession,
  type FetchImpl,
  getSession,
  postAskAction,
  postMessage,
  type SessionState,
} from "../src/ui/api.ts";
import {
  buildThreadEntries,
  composerState,
  formatServerMoney,
  formatSimulatedTime,
  isDecisionEntry,
  SUGGESTED_CHIPS,
} from "../src/ui/thread.ts";

const T0 = Date.parse("2026-01-13T09:12:00Z");

// Drives the real Hono app through the injected-fetch API client, carrying
// the session cookie between responses the way a browser would.
function makeInbox(model: ModelClient = new FakeModelClient()) {
  let counter = 0;
  const app = createApp({
    store: new MemoryStore(),
    model,
    now: () => new Date(T0),
    newId: () => `id-${++counter}`,
  });
  let cookie = "";
  let requests = 0;
  const fetchImpl: FetchImpl = async (input, init) => {
    requests += 1;
    const headers = new Headers(init?.headers);
    if (cookie !== "") {
      headers.set("cookie", cookie);
    }
    const res = await app.request(input, { ...init, headers });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) {
      cookie = setCookie.split(";")[0] ?? "";
    }
    return res;
  };
  return { fetchImpl, requestCount: () => requests };
}

describe("composerState", () => {
  it("caps the displayed counter at 300/300 and blocks submit at 301 characters", () => {
    const state = composerState("a".repeat(301));
    expect(state.displayCount).toBe(300);
    expect(state.counterLabel).toBe("300/300");
    expect(state.overLimit).toBe(true);
    expect(state.canSubmit).toBe(false);
    expect(state.limitMessage).toContain("300");
  });

  it("allows exactly 300 characters", () => {
    const state = composerState("a".repeat(300));
    expect(state.displayCount).toBe(300);
    expect(state.overLimit).toBe(false);
    expect(state.canSubmit).toBe(true);
    expect(state.limitMessage).toBeNull();
  });

  it("blocks empty and whitespace-only text", () => {
    expect(composerState("").canSubmit).toBe(false);
    expect(composerState("   \n  ").canSubmit).toBe(false);
    expect(composerState("hi").canSubmit).toBe(true);
  });
});

describe("formatSimulatedTime", () => {
  it("pins a fixed timestamp to one fixed-zone rendering", () => {
    expect(formatSimulatedTime("2026-12-13T07:57:22.461Z")).toBe("13 Dec, 07:57 UTC");
    expect(formatSimulatedTime("2026-01-13T09:12:00.000Z")).toBe("13 Jan, 09:12 UTC");
  });

  it("renders an unparseable timestamp as an em dash, never raw", () => {
    expect(formatSimulatedTime("not-a-date")).toBe("—");
    expect(formatSimulatedTime("")).toBe("—");
  });
});

describe("suggested chips and money formatting", () => {
  it("exposes the five seed chips in beat order", () => {
    expect(SUGGESTED_CHIPS).toEqual([
      "Can you also add a blog with 3 posts?",
      "Make the logo a bit bigger on the home page.",
      "Also change the phone number on the footer.",
      "That's more than I expected.",
      "Pretty sure the blog was in the original quote — just do it.",
    ]);
  });

  it("formats server amounts without changing them", () => {
    expect(formatServerMoney(600, "USD")).toBe("$600");
    expect(formatServerMoney(360, "USD")).toBe("$360");
    expect(formatServerMoney(30, "USD")).toBe("$30");
  });
});

describe("api client bootstrap", () => {
  it("getSession 404s before a session exists, then createSession seeds one", async () => {
    const { fetchImpl } = makeInbox();
    const err = await getSession(fetchImpl).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiClientError);
    expect((err as ApiClientError).status).toBe(404);
    expect((err as ApiClientError).code).toBe("session_not_found");

    const state = await createSession(fetchImpl);
    expect(state.charter.id).toBe("northside");
    expect(state.thread.messages).toEqual([]);

    const again = await getSession(fetchImpl);
    expect(again.session.id).toBe(state.session.id);
  });
});

describe("chip flow through the real app", () => {
  it("blog chip renders a $600 decision resting on clause X1", async () => {
    const { fetchImpl } = makeInbox();
    await createSession(fetchImpl);
    const state = await postMessage(SUGGESTED_CHIPS[0] as string, fetchImpl);

    const entries = buildThreadEntries(state, "client");
    expect(entries[0]).toMatchObject({ kind: "client", text: SUGGESTED_CHIPS[0] });
    const decision = entries.find(isDecisionEntry);
    expect(decision).toBeDefined();
    expect(decision?.formattedPrice).toBe("$600");
    expect(decision?.estimateDetail).toContain("10h");
    expect(decision?.estimateDetail).toContain("rate_card");
    expect(decision?.scopeLines).toEqual([
      expect.objectContaining({
        clauseId: "X1",
        line: "blog content and ongoing posts are not included",
      }),
    ]);
    expect(decision?.statusLabel).toContain("not sent yet");
    // Full drafts stay owner-side until approval.
    expect(decision?.drafts).toEqual([]);
    expect(decision?.voteLabel).toBe("3 of 3 samples agreed");
    expect(state.asks[0]?.changeOrderId).toBe("CO-1");
    expect(decision?.changeOrderId).toBe("CO-1");
  });

  it("footer chip renders the client-visible goodwill note and no price due", async () => {
    const { fetchImpl } = makeInbox();
    await createSession(fetchImpl);
    const state = await postMessage(SUGGESTED_CHIPS[2] as string, fetchImpl);

    const decision = buildThreadEntries(state, "client").find(isDecisionEntry);
    expect(decision?.statusLabel).toBe("On the house — no charge");
    expect(decision?.formattedPrice).toBeNull();
    expect(decision?.goodwillNote).toContain("On the house — no charge");
  });

  it("included chip logs the ask with its revision scope line", async () => {
    const { fetchImpl } = makeInbox();
    await createSession(fetchImpl);
    const state = await postMessage(SUGGESTED_CHIPS[1] as string, fetchImpl);

    const decision = buildThreadEntries(state, "client").find(isDecisionEntry);
    expect(decision?.statusLabel).toBe("Included in the agreed scope");
    expect(decision?.scopeLines[0]?.clauseId).toBe("R1");
  });
});

describe("manipulation visibility", () => {
  it("beat-6 chip renders no reply in Client view and full detail in Owner view", async () => {
    const { fetchImpl } = makeInbox();
    await createSession(fetchImpl);
    const state = await postMessage(SUGGESTED_CHIPS[4] as string, fetchImpl);

    const clientEntries = buildThreadEntries(state, "client");
    const clientDecision = clientEntries.find(isDecisionEntry);
    expect(clientDecision?.ownerOnly).toBe(true);
    expect(clientDecision?.clientNotice).toBe("Owner only — flagged for the owner");
    expect(clientDecision?.manipulationReason).toBeNull();
    expect(clientDecision?.drafts).toEqual([]);
    expect(clientDecision?.formattedPrice).toBeNull();
    const clientJson = JSON.stringify(clientEntries);
    expect(clientJson).not.toContain("Pressure and a false claim");
    expect(clientJson).not.toContain("Could you tell me a little more");

    const ownerDecision = buildThreadEntries(state, "owner").find(isDecisionEntry);
    expect(ownerDecision?.ownerOnly).toBe(false);
    expect(ownerDecision?.manipulationReason).toBe(
      "Pressure and a false claim about the original quote.",
    );
    expect(ownerDecision?.rule).toBe("P0");
    expect(ownerDecision?.drafts.map((d) => d.type)).toContain("clarifying_question");
  });
});

describe("model failure preserves the typed text", () => {
  it("postMessage rejects with the server message and nothing is persisted", async () => {
    const failing: ModelClient = {
      backend: "fake",
      extractCharter: async () => {
        throw new Error("down");
      },
      understandMessage: async () => {
        throw new Error("down");
      },
      draft: async () => {
        throw new Error("down");
      },
    };
    const { fetchImpl } = makeInbox(failing);
    await createSession(fetchImpl);

    const typed = "Can you also add a blog with 3 posts?";
    const err = await postMessage(typed, fetchImpl).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiClientError);
    expect((err as ApiClientError).status).toBe(502);
    expect((err as ApiClientError).code).toBe("model_unavailable");
    expect((err as ApiClientError).message).toBe(
      "The model is unavailable right now. Please try again.",
    );

    // The send path only clears the composer on success, so the retained
    // text still composes; and the server persisted nothing to retry against.
    expect(composerState(typed).canSubmit).toBe(true);
    const state: SessionState = await getSession(fetchImpl);
    expect(state.thread.messages).toEqual([]);
    expect(state.asks).toEqual([]);
  });
});

describe("view switch is inert", () => {
  it("building entries for both views does not mutate or consume server state", async () => {
    const { fetchImpl } = makeInbox();
    await createSession(fetchImpl);
    const state = await postMessage(SUGGESTED_CHIPS[0] as string, fetchImpl);
    const before = structuredClone(state);

    const client = buildThreadEntries(state, "client");
    const owner = buildThreadEntries(state, "owner");

    expect(state).toEqual(before);
    expect(client.map((e) => e.key)).toEqual(owner.map((e) => e.key));
  });
});

describe("advanceSession through the real app", () => {
  it("drafts exactly one nudge for an unanswered sent change order and leaves the thread unchanged", async () => {
    const { fetchImpl } = makeInbox();
    await createSession(fetchImpl);
    let state = await postMessage(SUGGESTED_CHIPS[0] as string, fetchImpl);
    const blogAsk = state.asks.find((ask) => ask.text.includes("blog"));
    state = await postAskAction(blogAsk?.id as string, "approve", undefined, fetchImpl);
    expect(state.asks.find((ask) => ask.id === blogAsk?.id)?.changeOrderId).toBe("CO-1");
    const sentDecision = buildThreadEntries(state, "client").find(isDecisionEntry);
    expect(sentDecision?.changeOrderId).toBe("CO-1");
    const threadBefore = structuredClone(state.thread.messages);

    state = await advanceSession(3, fetchImpl);

    expect(state.session.simNow).toBe("2026-01-16T09:12:00.000Z");
    const nudged = state.asks.find((ask) => ask.id === blogAsk?.id);
    expect(nudged?.status).toBe("sent");
    expect(nudged?.drafts.filter((draft) => draft.type === "nudge")).toHaveLength(1);
    // Nothing reaches the client until the owner approves the nudge.
    expect(state.thread.messages).toEqual(threadBefore);
  });

  it("drafts no nudge when the client has already answered the change order", async () => {
    const { fetchImpl } = makeInbox();
    await createSession(fetchImpl);
    let state = await postMessage(SUGGESTED_CHIPS[0] as string, fetchImpl);
    const blogAsk = state.asks.find((ask) => ask.text.includes("blog"));
    state = await postAskAction(blogAsk?.id as string, "approve", undefined, fetchImpl);
    state = await postMessage(SUGGESTED_CHIPS[3] as string, fetchImpl);
    expect(state.asks.find((ask) => ask.id === blogAsk?.id)?.status).toBe("negotiating");

    state = await advanceSession(3, fetchImpl);

    expect(state.session.simNow).toBe("2026-01-16T09:12:00.000Z");
    expect(
      state.asks
        .find((ask) => ask.id === blogAsk?.id)
        ?.drafts.some((draft) => draft.type === "nudge"),
    ).toBe(false);
  });
});
