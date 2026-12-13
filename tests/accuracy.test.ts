import { describe, expect, it } from "vitest";
import { createApp } from "../src/http/app.ts";
import { ApiErrorBody } from "../src/http/errors.ts";
import { scoreLastRunText } from "../src/service/accuracy.ts";

function appWithLoader(loadLastRun: (() => Promise<string | null>) | undefined) {
  return createApp({ loadLastRun });
}

const RUN_FILE = {
  meta: {
    model: "fake-model",
    k: 3,
    temperature: 0.7,
    split: "heldout",
    started_at: "2026-01-13T09:12:00Z",
    duration_ms: 12,
    commit: "abc",
    gate: { threshold: 0.85, passed: false, mode: "two-way" },
    disclosure: "First run scored 78.26% on these items before the two rules were added.",
  },
  items: [
    { id: "a_1", expected: "quote", predicted: "quote" },
    { id: "a_2", expected: "included", predicted: "included" },
    { id: "a_3", expected: "quote", predicted: "included" },
  ],
  // Deliberately wrong: the endpoint must recompute from items.
  metrics: {
    n: 99,
    class_accuracy: 0,
    clause_match_rate: 0,
    price_within_35pct: 0,
    confusion_matrix: [],
    manipulation_auto_replies: 7,
  },
};

describe("GET /api/accuracy", () => {
  it("recomputes metrics from items and passes meta through", async () => {
    const app = appWithLoader(async () => JSON.stringify(RUN_FILE));
    const res = await app.request("/api/accuracy");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    const metrics = body.metrics as {
      n: number;
      class_accuracy: number;
      confusion_matrix: number[][];
    };
    expect(metrics.n).toBe(3);
    expect(metrics.class_accuracy).toBe(0.6667);
    expect(body.class_accuracy).toBe(0.6667);
    expect(body.classAccuracy).toBe(0.6667);
    expect(body.accuracy).toBe(0.6667);
    expect(body.n).toBe(3);
    expect(body.itemCount).toBe(3);
    expect(body.heldoutItemCount).toBe(3);
    const confusionSum = metrics.confusion_matrix.flat().reduce((sum, value) => sum + value, 0);
    expect(confusionSum).toBe(3);
    expect(body.model).toBe("fake-model");
    expect(body.k).toBe(3);
    expect(body.split).toBe("heldout");
    expect(body.startedAt).toBe("2026-01-13T09:12:00Z");
    expect(body.started_at).toBe("2026-01-13T09:12:00Z");
    expect(body.gate).toEqual({ threshold: 0.85, passed: false, mode: "two-way" });
    expect(body.disclosure).toBe(
      "First run scored 78.26% on these items before the two rules were added.",
    );
  });

  it("passes gate and disclosure through, and omits them when absent or malformed", () => {
    const withMeta = scoreLastRunText(JSON.stringify(RUN_FILE));
    expect(withMeta?.gate).toEqual({ threshold: 0.85, passed: false, mode: "two-way" });
    expect(withMeta?.disclosure).toBe(
      "First run scored 78.26% on these items before the two rules were added.",
    );

    const absent = scoreLastRunText(JSON.stringify({ items: RUN_FILE.items }));
    expect(absent?.gate).toBeUndefined();
    expect(absent?.disclosure).toBeUndefined();

    const malformed = scoreLastRunText(
      JSON.stringify({
        meta: {
          gate: { threshold: "0.85", passed: "false", mode: "four-way" },
          disclosure: "",
        },
        items: RUN_FILE.items,
      }),
    );
    expect(malformed?.gate).toBeUndefined();
    expect(malformed?.disclosure).toBeUndefined();

    const badDisclosure = scoreLastRunText(
      JSON.stringify({ meta: { disclosure: 42 }, items: RUN_FILE.items }),
    );
    expect(badDisclosure?.disclosure).toBeUndefined();
  });

  it("scores an ungrounded camelCase item as ambiguous, matching the CLI scorer", async () => {
    const payload = scoreLastRunText(
      JSON.stringify({
        items: [
          {
            id: "a_1",
            expected: "ambiguous",
            predicted: "quote",
            verifiedClauses: [],
            boundaryConfirmed: false,
          },
        ],
      }),
    );
    expect(payload?.metrics.class_accuracy).toBe(1);
    expect(payload?.metrics.confusion_matrix[3]).toEqual([0, 0, 0, 1]);
  });

  it("counts distinct held-out items separately from scored asks", async () => {
    const payload = scoreLastRunText(
      JSON.stringify({
        items: [
          { id: "run_1", ask_index: 0, expected: "quote", predicted: "quote" },
          { id: "run_1", ask_index: 1, expected: "included", predicted: "quote" },
          { id: "run_2", ask_index: 0, expected: "ambiguous", predicted: "ambiguous" },
        ],
      }),
    );
    expect(payload?.itemCount).toBe(3);
    expect(payload?.heldoutItemCount).toBe(2);
  });

  it("flattens run items that nest asks", async () => {
    const payload = scoreLastRunText(
      JSON.stringify({
        items: [
          {
            id: "run_1",
            asks: [
              { expected: "quote", predicted: "quote" },
              { expected: "included", predicted: "quote" },
            ],
          },
        ],
      }),
    );
    expect(payload?.metrics.n).toBe(2);
    expect(payload?.metrics.class_accuracy).toBe(0.5);
  });

  it("reports metricsMatch true and echoes stored metrics when they match the recomputed ones", async () => {
    const matching = scoreLastRunText(
      JSON.stringify({
        items: RUN_FILE.items,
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
      }),
    );
    expect(matching?.metricsMatch).toBe(true);
    expect(matching?.storedMetrics?.class_accuracy).toBe(0.6667);
    expect(matching?.stored_metrics).toEqual(matching?.storedMetrics);
  });

  it("reports metricsMatch null and omits stored metrics when the file carries none", async () => {
    const payload = scoreLastRunText(JSON.stringify({ items: RUN_FILE.items }));
    expect(payload?.metricsMatch).toBeNull();
    expect(payload?.storedMetrics).toBeUndefined();
    expect(payload?.stored_metrics).toBeUndefined();
  });

  it("reports metricsMatch false for a present-but-malformed stored copy (string-typed field)", async () => {
    const payload = scoreLastRunText(
      JSON.stringify({
        items: RUN_FILE.items,
        metrics: {
          n: 3,
          class_accuracy: "0.99",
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
      }),
    );
    expect(payload?.metricsMatch).toBe(false);
    expect(payload?.storedMetrics).toBeUndefined();
    expect(payload?.stored_metrics).toBeUndefined();
    expect(payload?.metrics.class_accuracy).toBe(0.6667);
  });

  it("reports metricsMatch false for a stored copy with a missing required field", async () => {
    const payload = scoreLastRunText(
      JSON.stringify({
        items: RUN_FILE.items,
        metrics: {
          n: 3,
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
      }),
    );
    expect(payload?.metricsMatch).toBe(false);
    expect(payload?.storedMetrics).toBeUndefined();
    expect(payload?.metrics.class_accuracy).toBe(0.6667);
  });

  it("answers 503 in the error shape when the file is missing or garbage", async () => {
    for (const loader of [async () => null, async () => "{not json", async () => '{"nope":true}']) {
      const app = appWithLoader(loader);
      const res = await app.request("/api/accuracy");
      expect(res.status).toBe(503);
      expect(res.status).not.toBe(500);
      const parsed = ApiErrorBody.parse(await res.json());
      expect(parsed.error.code).toBe("accuracy_unavailable");
    }
    const noLoader = appWithLoader(undefined);
    const res = await noLoader.request("/api/accuracy");
    expect(res.status).toBe(503);
  });
});
