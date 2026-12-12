import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Ask } from "../src/core/schemas.ts";
import { MemoryStore } from "../src/store/memory.ts";
import { NORTHSIDE_SEED } from "../src/store/seed.ts";
import { SqliteStore } from "../src/store/sqlite.ts";
import type { Store } from "../src/store/store.ts";

const T0 = "2026-01-13T09:12:00Z";

function makeAsk(id: string, status: Ask["status"]): Ask {
  return {
    id,
    messageId: "msg_01",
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
    status,
    drafts: [{ type: "change_order", text: "…" }],
  };
}

async function seededStore(make: () => Store): Promise<{ store: Store; sessionId: string }> {
  const store = make();
  const session = await store.createSession({
    id: "session-1",
    seed: NORTHSIDE_SEED,
    createdAt: T0,
    simNow: T0,
  });
  return { store, sessionId: session.id };
}

const factories: Array<[string, () => Store]> = [
  ["memory", () => new MemoryStore()],
  ["sqlite", () => new SqliteStore(":memory:")],
];

for (const [name, make] of factories) {
  describe(`Store (${name})`, () => {
    it("create -> getSession/getCharter round-trip equals the seed; unknown id is null", async () => {
      const { store, sessionId } = await seededStore(make);
      expect(await store.getSession(sessionId)).toEqual({
        id: "session-1",
        createdAt: T0,
        simNow: T0,
      });
      const charter = await store.getCharter(sessionId);
      expect(charter).toEqual(NORTHSIDE_SEED);
      expect(charter?.id).toBe("northside");
      expect(charter?.goodwill.hoursPerMonth).toBe(2);
      expect(charter?.clauses.map((clause) => clause.id)).toEqual([
        "D1",
        "D2",
        "R1",
        "X1",
        "X2",
        "X3",
        "X4",
        "B1",
      ]);
      expect(await store.getSession("nope")).toBeNull();
      expect(await store.getCharter("nope")).toBeNull();
      await store.close();
    });

    it("every proposal clause sourceQuote appears verbatim in sourceText", () => {
      for (const clause of NORTHSIDE_SEED.clauses) {
        if (clause.origin === "proposal" && clause.sourceQuote) {
          expect(NORTHSIDE_SEED.sourceText).toContain(clause.sourceQuote);
        }
      }
    });

    it("messages append and list in insertion order", async () => {
      const { store, sessionId } = await seededStore(make);
      await store.appendMessage({
        id: "msg-1",
        sessionId,
        role: "client",
        text: "Can you also add a blog with 3 posts?",
        simAt: T0,
      });
      await store.appendMessage({
        id: "msg-2",
        sessionId,
        role: "owner",
        text: "That is new work.",
        simAt: T0,
      });
      const messages = await store.listMessages(sessionId);
      expect(messages.map((message) => message.id)).toEqual(["msg-1", "msg-2"]);
      expect(messages[0]?.text).toContain("blog");
      await store.close();
    });

    it("asks save/get/list, and re-save with an advanced status replaces the record", async () => {
      const { store, sessionId } = await seededStore(make);
      await store.saveAsk(sessionId, makeAsk("ask_01", "quoted"));
      await store.saveAsk(sessionId, makeAsk("ask_02", "flagged"));
      expect(await store.getAsk(sessionId, "ask_01")).toEqual(makeAsk("ask_01", "quoted"));
      expect((await store.listAsks(sessionId)).map((ask) => ask.id)).toEqual(["ask_01", "ask_02"]);

      await store.saveAsk(sessionId, makeAsk("ask_01", "sent"));
      expect((await store.getAsk(sessionId, "ask_01"))?.status).toBe("sent");
      expect(await store.getAsk(sessionId, "nope")).toBeNull();
      await store.close();
    });

    it("decisions append in order and accumulate (append-only surface)", async () => {
      const { store, sessionId } = await seededStore(make);
      const first = await store.appendDecision({
        id: "dec-1",
        sessionId,
        askId: "ask_01",
        rule: "P3",
        action: "quote",
        confidence: 1,
        at: T0,
      });
      const second = await store.appendDecision({
        id: "dec-2",
        sessionId,
        askId: null,
        rule: "P1",
        action: "included",
        confidence: 0.67,
        at: T0,
      });
      expect(first).toBe("dec-1");
      expect(second).toBe("dec-2");
      const decisions = await store.listDecisions(sessionId);
      expect(decisions.map((decision) => decision.id)).toEqual(["dec-1", "dec-2"]);
      expect(decisions[0]).toMatchObject({ rule: "P3", action: "quote", confidence: 1 });
      await store.close();
    });

    it("goodwill debits never take the monthly balance negative; a new month is full again", async () => {
      const { store, sessionId } = await seededStore(make);
      expect(
        await store.tryDebitGoodwill({
          id: "gw-1",
          sessionId,
          askId: "ask_01",
          hours: 0.5,
          at: "2026-01-13T09:12:00Z",
        }),
      ).toBe(true);
      expect(await store.goodwillGiven(sessionId, "2026-01")).toBe(0.5);

      expect(
        await store.tryDebitGoodwill({
          id: "gw-2",
          sessionId,
          askId: "ask_02",
          hours: 1.5,
          at: "2026-01-20T09:12:00Z",
        }),
      ).toBe(true);
      expect(await store.goodwillGiven(sessionId, "2026-01")).toBe(2);

      expect(
        await store.tryDebitGoodwill({
          id: "gw-3",
          sessionId,
          askId: "ask_03",
          hours: 0.25,
          at: "2026-01-21T09:12:00Z",
        }),
      ).toBe(false);
      expect(await store.goodwillGiven(sessionId, "2026-01")).toBe(2);
      expect(await store.listGoodwillDebits(sessionId)).toHaveLength(2);

      expect(
        await store.tryDebitGoodwill({
          id: "gw-4",
          sessionId,
          askId: "ask_04",
          hours: 0.5,
          at: "2026-02-01T09:12:00Z",
        }),
      ).toBe(true);
      expect(await store.goodwillGiven(sessionId, "2026-02")).toBe(0.5);
      await store.close();
    });

    it("model cache miss is null; set/get round-trips and overwrite replaces", async () => {
      const { store } = await seededStore(make);
      expect(await store.getModelCache("k1")).toBeNull();
      await store.setModelCache("k1", { asks: [1, 2] }, T0);
      expect(await store.getModelCache("k1")).toEqual({ asks: [1, 2] });
      await store.setModelCache("k1", { asks: [3] }, T0);
      expect(await store.getModelCache("k1")).toEqual({ asks: [3] });
      await store.close();
    });

    it("model call counter accumulates per day and is keyed by day", async () => {
      const { store } = await seededStore(make);
      expect(await store.getModelCalls("2026-01-13")).toBe(0);
      expect(await store.addModelCalls("2026-01-13", 3)).toBe(3);
      expect(await store.addModelCalls("2026-01-13", 2)).toBe(5);
      expect(await store.getModelCalls("2026-01-13")).toBe(5);
      expect(await store.addModelCalls("2026-01-14", 1)).toBe(1);
      expect(await store.getModelCalls("2026-01-13")).toBe(5);
      expect(await store.getModelCalls("2026-01-14")).toBe(1);
      await store.close();
    });

    it("reset keeps id and createdAt, restores the charter and simNow, and clears everything else", async () => {
      const { store, sessionId } = await seededStore(make);
      await store.appendMessage({
        id: "msg-1",
        sessionId,
        role: "client",
        text: "hello",
        simAt: T0,
      });
      await store.saveAsk(sessionId, makeAsk("ask_01", "quoted"));
      await store.appendDecision({
        id: "dec-1",
        sessionId,
        askId: "ask_01",
        rule: "P3",
        action: "quote",
        confidence: 1,
        at: T0,
      });
      await store.tryDebitGoodwill({
        id: "gw-1",
        sessionId,
        askId: "ask_01",
        hours: 0.5,
        at: T0,
      });
      await store.setSimNow(sessionId, "2026-01-16T09:12:00Z");

      await store.resetSession(sessionId, NORTHSIDE_SEED, T0);

      expect(await store.getSession(sessionId)).toEqual({
        id: "session-1",
        createdAt: T0,
        simNow: T0,
      });
      expect(await store.getCharter(sessionId)).toEqual(NORTHSIDE_SEED);
      expect(await store.listMessages(sessionId)).toEqual([]);
      expect(await store.listAsks(sessionId)).toEqual([]);
      expect(await store.listDecisions(sessionId)).toEqual([]);
      expect(await store.listGoodwillDebits(sessionId)).toEqual([]);
      expect(await store.goodwillGiven(sessionId, "2026-01")).toBe(0);
      await store.close();
    });

    it("updateCharter replaces the stored charter", async () => {
      const { store, sessionId } = await seededStore(make);
      const updated = structuredClone(NORTHSIDE_SEED);
      updated.rateCard.hourlyRate = 75;
      await store.updateCharter(sessionId, updated);
      expect((await store.getCharter(sessionId))?.rateCard.hourlyRate).toBe(75);
      await store.close();
    });
  });
}

describe("SqliteStore file persistence", () => {
  const dir = mkdtempSync(join(tmpdir(), "proviso-store-"));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("a file-backed store persists a session across close/reopen", async () => {
    const path = join(dir, "proviso.db");
    const first = new SqliteStore(path);
    await first.createSession({ id: "session-1", seed: NORTHSIDE_SEED, createdAt: T0, simNow: T0 });
    await first.appendMessage({
      id: "msg-1",
      sessionId: "session-1",
      role: "client",
      text: "hello",
      simAt: T0,
    });
    await first.close();

    const reopened = new SqliteStore(path);
    expect(await reopened.getSession("session-1")).toEqual({
      id: "session-1",
      createdAt: T0,
      simNow: T0,
    });
    expect(await reopened.getCharter("session-1")).toEqual(NORTHSIDE_SEED);
    expect((await reopened.listMessages("session-1")).map((m) => m.id)).toEqual(["msg-1"]);
    await reopened.close();
  });
});
