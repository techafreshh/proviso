import { describe, expect, it } from "vitest";
import { createApp } from "../src/http/app.ts";
import type { ModelClient } from "../src/llm/client.ts";
import { FakeModelClient } from "../src/llm/fake.ts";
import { MemoryStore } from "../src/store/memory.ts";
import {
  ApiClientError,
  createSession,
  type FetchImpl,
  getAccuracy,
  getSession,
  postMessage,
  resetSession,
} from "../src/ui/api.ts";
import {
  accuracyDisagreement,
  accuracyGateLabel,
  accuracyMetricLabel,
  historyRows,
  ledgerTiles,
  policyConfigLine,
  policyRows,
} from "../src/ui/panels.ts";
import { SUGGESTED_CHIPS } from "../src/ui/thread.ts";

const T0 = Date.parse("2026-01-13T09:12:00Z");

// Drives the real Hono app through the injected-fetch API client, carrying
// the session cookie between responses the way a browser would.
function makeInbox(
  model: ModelClient = new FakeModelClient(),
  loadLastRun?: () => Promise<string | null>,
) {
  let counter = 0;
  const deps: Parameters<typeof createApp>[0] = {
    store: new MemoryStore(),
    model,
    now: () => new Date(T0),
    newId: () => `id-${++counter}`,
  };
  if (loadLastRun) {
    deps.loadLastRun = loadLastRun;
  }
  const app = createApp(deps);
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

const RUN_FILE = {
  meta: {
    model: "fake-model",
    k: 3,
    split: "heldout",
    started_at: "2026-01-13T09:12:00Z",
  },
  items: [
    { id: "a_1", expected: "quote", predicted: "quote" },
    { id: "a_2", expected: "included", predicted: "included" },
    { id: "a_3", expected: "quote", predicted: "included" },
  ],
  metrics: {
    n: 3,
    class_accuracy: 0.6667,
    clause_match_rate: 0,
    price_within_35pct: 0,
    confusion_matrix: [
      [1, 0, 0, 0],
      [1, 1, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ],
    manipulation_auto_replies: 0,
  },
};

describe("ledger tiles, history and reset", () => {
  it("reads Agreed $0 / Quoted $600 / Goodwill 0.5h of 2h after beats 1+3 and approving beat 1", async () => {
    const { fetchImpl } = makeInbox();
    await createSession(fetchImpl);
    await postMessage(SUGGESTED_CHIPS[0] as string, fetchImpl);
    let state = await postMessage(SUGGESTED_CHIPS[2] as string, fetchImpl);

    const beat1 = state.asks.find((ask) => ask.text.includes("blog"));
    expect(beat1).toBeDefined();
    const approveRes = await fetchImpl(`/api/asks/${beat1?.id}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(approveRes.status).toBe(200);
    state = (await approveRes.json()) as typeof state;

    const tiles = ledgerTiles(state);
    expect(tiles.agreedLabel).toBe("Agreed $0");
    expect(tiles.quotedLabel).toBe("Quoted, not agreed $600");
    expect(tiles.goodwillLabel).toBe("Goodwill given 0.5h of 2h");
    expect(tiles.goodwillMoneyLabel).toBe("$30 equivalent");
  });

  it("history row for beat 1 carries its message time, P3 quote and $600 amount", async () => {
    const { fetchImpl } = makeInbox();
    await createSession(fetchImpl);
    const state = await postMessage(SUGGESTED_CHIPS[0] as string, fetchImpl);

    const rows = historyRows(state);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.at).toBe("13 Jan, 09:12 UTC");
    expect(rows[0]?.at).not.toBe(state.thread.messages[0]?.simAt);
    expect(rows[0]?.rule).toBe("P3");
    expect(rows[0]?.action).toBe("quote");
    expect(rows[0]?.amountLabel).toBe("$600");
    expect(rows[0]?.status).toContain("not sent yet");
  });

  it("resetSession returns the seeded empty state and a later getSession matches", async () => {
    const { fetchImpl } = makeInbox();
    await createSession(fetchImpl);
    await postMessage(SUGGESTED_CHIPS[0] as string, fetchImpl);

    const fresh = await resetSession(fetchImpl);
    expect(fresh.asks).toEqual([]);
    expect(fresh.thread.messages).toEqual([]);
    expect(fresh.ledger.agreed).toBe(0);
    expect(fresh.ledger.quotedNotAgreed).toBe(0);
    expect(fresh.ledger.goodwillHoursGiven).toBe(0);

    const again = await getSession(fetchImpl);
    expect(again.asks).toEqual([]);
    expect(again.thread.messages).toEqual([]);
    expect(again.ledger).toEqual(fresh.ledger);
  });
});

describe("policy panel helpers", () => {
  it("rows follow POLICY_ROWS order with actions, and the config line shows live values", async () => {
    const { fetchImpl } = makeInbox();
    const state = await createSession(fetchImpl);

    const rows = policyRows(state.config, state.charter);
    expect(rows.map((row) => row.rule)).toEqual(["P0", "P5", "P1", "P1b", "P2", "P3", "P4"]);
    expect(rows.map((row) => row.action)).toEqual([
      "flag",
      "answer",
      "included",
      "included",
      "goodwill",
      "quote",
      "quote",
    ]);

    const config = { k: 3, lowConfidence: 0.55, highConfidence: 0.8, followupAfterHours: 72 };
    const line = policyConfigLine(config);
    expect(line).toContain("3");
    expect(line).toContain("0.55");
    expect(line).toContain("0.80");
    expect(line).toContain("72");

    const themed = policyRows(config, state.charter);
    const p2 = themed.find((row) => row.rule === "P2");
    expect(p2?.text).toContain("0.80");
    expect(p2?.text).toContain("rate_card");
  });
});

describe("accuracy panel data", () => {
  it("recomputed metrics match the stored copy when the file is untampered", async () => {
    const { fetchImpl } = makeInbox(new FakeModelClient(), async () => JSON.stringify(RUN_FILE));
    const payload = await getAccuracy(fetchImpl);
    expect(payload.metrics.class_accuracy).toBe(0.6667);
    expect(payload.metricsMatch).toBe(true);
    expect(accuracyDisagreement(payload)).toBeNull();
    expect(accuracyMetricLabel(payload.metrics.class_accuracy)).toBe("66.67% (0.6667)");
  });

  it("tampering the stored class_accuracy flips metricsMatch and reports both values", async () => {
    const tampered = structuredClone(RUN_FILE);
    tampered.metrics.class_accuracy = 0.99;
    const { fetchImpl } = makeInbox(new FakeModelClient(), async () => JSON.stringify(tampered));

    const payload = await getAccuracy(fetchImpl);
    expect(payload.metrics.class_accuracy).toBe(0.6667);
    expect(payload.metricsMatch).toBe(false);
    expect(payload.storedMetrics?.class_accuracy).toBe(0.99);

    const disagreement = accuracyDisagreement(payload);
    expect(disagreement?.stored?.class_accuracy).toBe(0.99);
    expect(disagreement?.recomputed.class_accuracy).toBe(0.6667);
  });

  it("a malformed stored copy still flags a disagreement with no stored values to show", async () => {
    const malformed = structuredClone(RUN_FILE) as unknown as {
      items: unknown[];
      metrics: Record<string, unknown>;
    };
    malformed.metrics.class_accuracy = "0.99";
    const { fetchImpl } = makeInbox(new FakeModelClient(), async () => JSON.stringify(malformed));

    const payload = await getAccuracy(fetchImpl);
    expect(payload.metricsMatch).toBe(false);
    expect(payload.storedMetrics).toBeUndefined();

    const disagreement = accuracyDisagreement(payload);
    expect(disagreement).not.toBeNull();
    expect(disagreement?.stored).toBeNull();
    expect(disagreement?.recomputed.class_accuracy).toBe(0.6667);
  });

  it("gate label uses the payload mode verbatim over the derived accuracy", () => {
    expect(
      accuracyGateLabel({
        gate: { threshold: 0.85, passed: true, mode: "three-way" },
        metrics: { class_accuracy: 0.6667 },
      }),
    ).toBe("three-way");
    expect(
      accuracyGateLabel({
        gate: { threshold: 0.85, passed: false, mode: "two-way" },
        metrics: { class_accuracy: 0.9 },
      }),
    ).toBe("two-way (owner confirmation on everything)");
  });

  it("gate label falls back to deriving the mode from class accuracy at the 0.85 gate", () => {
    expect(accuracyGateLabel({ metrics: { class_accuracy: 0.6667 } })).toBe(
      "two-way (owner confirmation on everything)",
    );
    expect(accuracyGateLabel({ metrics: { class_accuracy: 0.85 } })).toBe("three-way");
    expect(accuracyGateLabel({ metrics: { class_accuracy: 0.9 } })).toBe("three-way");
  });

  it("a missing run file rejects with the 503 accuracy_unavailable error", async () => {
    const { fetchImpl } = makeInbox(new FakeModelClient(), async () => null);
    const err = await getAccuracy(fetchImpl).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiClientError);
    expect((err as ApiClientError).status).toBe(503);
    expect((err as ApiClientError).code).toBe("accuracy_unavailable");
  });
});
