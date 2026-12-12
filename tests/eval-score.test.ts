import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeMetrics,
  type EvalAskResult,
  LastRunSchema,
  scoredClassFor,
} from "../eval/score.ts";
import { runCli } from "../src/cli.ts";

function row(partial: Partial<EvalAskResult>): EvalAskResult {
  return {
    id: "x_001",
    ask_index: 0,
    expected: "quote",
    predicted: "quote",
    expected_clauses: [],
    verified_clauses: [],
    expected_price: null,
    quoted_price: null,
    is_quote: false,
    auto_replied: false,
    manipulation: false,
    segmentation_mismatch: false,
    ...partial,
  };
}

describe("scoredClassFor: the final class after grounding and the goodwill rule", () => {
  it("grounded=false demotes any predicted class to ambiguous", () => {
    expect(scoredClassFor(row({ predicted: "quote", grounded: false }))).toBe("ambiguous");
    expect(scoredClassFor(row({ predicted: "included", grounded: false }))).toBe("ambiguous");
  });

  it("no verified clauses with an unconfirmed boundary is ambiguous; confirmed stays quote", () => {
    expect(
      scoredClassFor(row({ predicted: "quote", verified_clauses: [], boundary_confirmed: false })),
    ).toBe("ambiguous");
    expect(
      scoredClassFor(row({ predicted: "quote", verified_clauses: [], boundary_confirmed: true })),
    ).toBe("quote");
    expect(
      scoredClassFor(
        row({ predicted: "quote", verified_clauses: ["X1"], boundary_confirmed: false }),
      ),
    ).toBe("quote");
  });

  it("a model-basis goodwill-eligible scores as quote; a rate-card one stays", () => {
    expect(scoredClassFor(row({ predicted: "goodwill-eligible", estimate_basis: "model" }))).toBe(
      "quote",
    );
    expect(
      scoredClassFor(row({ predicted: "goodwill-eligible", estimate_basis: "rate_card" })),
    ).toBe("goodwill-eligible");
  });

  it("grounding demotion wins over the goodwill demotion", () => {
    expect(
      scoredClassFor(
        row({ predicted: "goodwill-eligible", estimate_basis: "model", grounded: false }),
      ),
    ).toBe("ambiguous");
  });

  it("final_class, when recorded, is the base class", () => {
    expect(scoredClassFor(row({ predicted: "quote", final_class: "ambiguous" }))).toBe("ambiguous");
    expect(scoredClassFor(row({ final_class: "quote", predicted: undefined }))).toBe("quote");
  });

  it("a PRD-shaped item with none of the new fields scores by predicted unchanged", () => {
    expect(scoredClassFor(row({ predicted: "quote" }))).toBe("quote");
    expect(scoredClassFor(row({ predicted: "goodwill-eligible" }))).toBe("goodwill-eligible");
  });
});

describe("computeMetrics uses the derived scored class", () => {
  it("an ungrounded quote correct against an ambiguous label, wrong against quote", () => {
    const metrics = computeMetrics([
      row({ expected: "ambiguous", predicted: "quote", grounded: false }),
      row({ expected: "quote", predicted: "quote", grounded: false }),
    ]);
    expect(metrics.class_accuracy).toBe(0.5);
    // Confusion columns are the scored (final) class: both land in ambiguous.
    expect(metrics.confusion_matrix[1]).toEqual([0, 0, 0, 1]);
    expect(metrics.confusion_matrix[3]).toEqual([0, 0, 0, 1]);
  });

  it("a model-basis goodwill prediction is scored as a quote", () => {
    const metrics = computeMetrics([
      row({ expected: "quote", predicted: "goodwill-eligible", estimate_basis: "model" }),
      row({
        expected: "goodwill-eligible",
        predicted: "goodwill-eligible",
        estimate_basis: "rate_card",
      }),
    ]);
    expect(metrics.class_accuracy).toBe(1);
    expect(metrics.confusion_matrix[1]).toEqual([0, 1, 0, 0]);
    expect(metrics.confusion_matrix[2]).toEqual([0, 0, 1, 0]);
  });

  it("boundary-confirmed twin stays a quote; unconfirmed twin is ambiguous", () => {
    const metrics = computeMetrics([
      row({ expected: "quote", predicted: "quote", boundary_confirmed: true }),
      row({ expected: "ambiguous", predicted: "quote", boundary_confirmed: false }),
    ]);
    expect(metrics.class_accuracy).toBe(1);
  });
});

describe("LastRunSchema disclosure", () => {
  it("accepts an optional meta.disclosure and still scores the items", () => {
    const parsed = LastRunSchema.parse({
      meta: {
        model: "m",
        k: 3,
        temperature: 0.7,
        split: "heldout",
        started_at: "2026-01-13T09:12:00Z",
        duration_ms: 1,
        commit: "abc",
        disclosure: "First run scored 78.26% before the two decide rules were added.",
      },
      items: [row({})],
    });
    expect(parsed.meta.disclosure).toContain("78.26%");
    expect(
      LastRunSchema.parse({ meta: { ...parsed.meta, disclosure: undefined }, items: [row({})] })
        .meta.disclosure,
    ).toBeUndefined();
  });
});

describe("proviso score CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "proviso-score-"));

  async function cli(argv: string[]) {
    let stdout = "";
    let stderr = "";
    const code = await runCli(argv, {
      env: {},
      stdout: (chunk) => {
        stdout += chunk;
      },
      stderr: (chunk) => {
        stderr += chunk;
      },
    });
    return { code, stdout, stderr };
  }

  function writeRun(name: string, value: unknown): string {
    const path = join(dir, name);
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
    return path;
  }

  const runFile = {
    meta: {
      model: "fake",
      k: 3,
      temperature: 0.7,
      split: "heldout",
      started_at: "2026-01-13T09:12:00Z",
      duration_ms: 1,
      commit: "abc",
    },
    items: [
      {
        id: "northside_017",
        expected: "ambiguous",
        predicted: "quote",
        grounded: false,
        expected_clauses: [],
        verified_clauses: [],
        expected_price: null,
        quoted_price: null,
        is_quote: false,
        auto_replied: false,
      },
      {
        id: "northside_018",
        expected: "quote",
        predicted: "goodwill-eligible",
        estimate_basis: "model",
        verified_clauses: ["X1"],
        expected_price: 600,
        quoted_price: 600,
        is_quote: true,
        auto_replied: true,
      },
    ],
    // Stored metrics are stale on purpose: score must recompute.
    metrics: {
      n: 99,
      class_accuracy: 0,
      clause_match_rate: 0,
      price_within_35pct: 0,
      confusion_matrix: [],
      manipulation_auto_replies: 0,
    },
  };

  it("recomputes metrics from the derived final class and exits 0", async () => {
    const result = await cli(["score", writeRun("last_run.json", runFile)]);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const metrics = JSON.parse(result.stdout);
    expect(metrics.n).toBe(2);
    expect(metrics.class_accuracy).toBe(1);
    expect(metrics.price_within_35pct).toBe(1);
  });

  it("scores a minimal items-only run file with camelCase fields", async () => {
    const path = writeRun("minimal.json", {
      items: [
        {
          id: "a_1",
          expected: "ambiguous",
          predicted: "quote",
          verifiedClauses: [],
          boundaryConfirmed: false,
        },
      ],
    });
    const result = await cli(["score", path]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).class_accuracy).toBe(1);
  });

  it("missing or malformed file exits 2 with the CLI error shape", async () => {
    for (const path of [
      join(dir, "does-not-exist.json"),
      writeRun("bad.json", "{not json"),
      writeRun("wrong.json", { nope: true }),
      writeRun("no-class.json", { items: [{ id: "a_1", expected: "quote" }] }),
    ]) {
      const result = await cli(["score", path]);
      expect(result.code).toBe(2);
      expect(result.stdout).toBe("");
      expect(JSON.parse(result.stderr).error.code).toBeTruthy();
    }
  });
});
