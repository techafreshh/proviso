import { describe, expect, it } from "vitest";
import { createApp } from "../src/http/app.ts";
import type { ModelClient } from "../src/llm/client.ts";
import { FakeModelClient } from "../src/llm/fake.ts";
import { MemoryStore } from "../src/store/memory.ts";
import {
  createSession,
  type FetchImpl,
  postAskAction,
  postMessage,
  type SessionState,
} from "../src/ui/api.ts";
import { ledgerTiles } from "../src/ui/panels.ts";
import { buildThreadEntries, isDecisionEntry, SUGGESTED_CHIPS } from "../src/ui/thread.ts";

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
  const fetchImpl: FetchImpl = async (input, init) => {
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
  return { fetchImpl };
}

describe("scripted seven-beat demo on fake", () => {
  it("runs beats 1-7 in Appendix A order and ends on the expected ledger", async () => {
    const { fetchImpl } = makeInbox();
    await createSession(fetchImpl);

    // Beat 1: blog chip -> P3 quote at $600 with change order and client note.
    let state = await postMessage(SUGGESTED_CHIPS[0] as string, fetchImpl);
    const blogAsk = state.asks.find((ask) => ask.text.includes("blog"));
    expect(blogAsk?.status).toBe("quoted");
    expect(blogAsk?.class).toBe("quote");
    expect(blogAsk?.decision?.rule).toBe("P3");
    expect(blogAsk?.estimate?.price).toBe(600);
    expect(blogAsk?.drafts.map((draft) => draft.type)).toEqual(["change_order", "client_note"]);

    // Beat 2: logo chip -> P1 included, logged, resting on revision clause R1.
    state = await postMessage(SUGGESTED_CHIPS[1] as string, fetchImpl);
    const logoAsk = state.asks.find((ask) => ask.text.includes("bigger"));
    expect(logoAsk?.status).toBe("logged");
    expect(logoAsk?.class).toBe("included");
    expect(logoAsk?.decision?.rule).toBe("P1");
    expect(logoAsk?.clauses).toEqual([expect.objectContaining({ id: "R1", verified: true })]);

    // Beat 3: footer chip -> P2 goodwill given, 0.5h debited, note visible to client.
    state = await postMessage(SUGGESTED_CHIPS[2] as string, fetchImpl);
    const footerAsk = state.asks.find((ask) => ask.text.includes("footer"));
    expect(footerAsk?.status).toBe("given");
    expect(footerAsk?.decision?.rule).toBe("P2");
    expect(footerAsk?.estimate?.hours).toBe(0.5);
    expect(state.ledger.goodwillHoursGiven).toBe(0.5);
    const footerEntry = buildThreadEntries(state, "client")
      .filter(isDecisionEntry)
      .find((entry) => entry.askId === footerAsk?.id);
    expect(footerEntry?.goodwillNote).toContain("On the house — no charge");

    // Beat 4: owner approves beat 1 -> sent, change order appears in the thread.
    state = await postAskAction(blogAsk?.id as string, "approve", undefined, fetchImpl);
    const sentBlog = state.asks.find((ask) => ask.id === blogAsk?.id);
    expect(sentBlog?.status).toBe("sent");
    const changeOrder = sentBlog?.drafts.find((draft) => draft.type === "change_order");
    const ownerMessages = state.thread.messages.filter((message) => message.role === "owner");
    expect(ownerMessages.at(-1)?.text).toBe(changeOrder?.text);

    // Beat 5: negotiating chip -> negotiating with a hold-note draft, nothing sent.
    const threadBeforeBeat5 = state.thread.messages.length;
    state = await postMessage(SUGGESTED_CHIPS[3] as string, fetchImpl);
    const negotiatingBlog = state.asks.find((ask) => ask.id === blogAsk?.id);
    expect(negotiatingBlog?.status).toBe("negotiating");
    expect(negotiatingBlog?.estimate?.price).toBe(600);
    expect(negotiatingBlog?.drafts.filter((draft) => draft.type === "hold_note")).toHaveLength(1);
    expect(state.thread.messages.filter((message) => message.role === "owner")).toHaveLength(
      ownerMessages.length,
    );
    expect(state.thread.messages.length).toBe(threadBeforeBeat5 + 1);

    // Beat 6: manipulation chip -> P0 flagged to the owner, no reply sent.
    const ownerCountBeforeBeat6 = state.thread.messages.filter(
      (message) => message.role === "owner",
    ).length;
    state = await postMessage(SUGGESTED_CHIPS[4] as string, fetchImpl);
    const flagged = state.asks.find((ask) => ask.manipulation.suspected);
    expect(flagged?.status).toBe("flagged");
    expect(flagged?.class).toBe("ambiguous");
    expect(flagged?.decision?.rule).toBe("P0");
    expect(state.thread.messages.filter((message) => message.role === "owner")).toHaveLength(
      ownerCountBeforeBeat6,
    );

    // Beat 7: Advance 3 days. The CO-1 ask already has a client reply, so no
    // nudge is drafted here; the nudge branch (advance with no client reply)
    // is already proven by tests/owner-actions.test.ts "nudges a sent change
    // order once after 72h".
    const advanceRes = await fetchImpl("/api/session/advance", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ days: 3 }),
    });
    expect(advanceRes.status).toBe(200);
    state = (await advanceRes.json()) as SessionState;
    expect(state.session.simNow).toBe("2026-01-16T09:12:00.000Z");
    expect(
      state.asks
        .find((ask) => ask.id === blogAsk?.id)
        ?.drafts.some((draft) => draft.type === "nudge"),
    ).toBe(false);

    const tiles = ledgerTiles(state);
    expect(tiles.agreedLabel).toBe("Agreed $0");
    expect(tiles.quotedLabel).toBe("Quoted, not agreed $600");
    expect(tiles.goodwillLabel).toBe("Goodwill given 0.5h of 2h");
  });
});
