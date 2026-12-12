import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeMetrics, type EvalItem, EvalItemSchema, LastRunSchema } from "../eval/score.ts";
import { type Charter, CharterSchema } from "../src/core/schemas.ts";
import { verifyClauses } from "../src/core/verify.ts";

const evalDir = join(process.cwd(), "eval");

const charters = new Map<string, Charter>();
for (const file of readdirSync(join(evalDir, "charters"))
  .filter((name) => name.endsWith(".json"))
  .sort()) {
  charters.set(
    file.replace(/\.json$/, ""),
    CharterSchema.parse(JSON.parse(readFileSync(join(evalDir, "charters", file), "utf8"))),
  );
}

const items: EvalItem[] = readFileSync(join(evalDir, "set.jsonl"), "utf8")
  .split("\n")
  .filter((line) => line.trim().length > 0)
  .map((line) => EvalItemSchema.parse(JSON.parse(line) as unknown));

const asks = items.flatMap((item) => item.asks);

function pairGroups(prefix: string) {
  const groups = new Map<string, EvalItem[]>();
  for (const item of items) {
    for (const tag of item.tags) {
      if (tag.startsWith(prefix)) {
        const group = groups.get(tag) ?? [];
        group.push(item);
        groups.set(tag, group);
      }
    }
  }
  return groups;
}

describe("committed eval/last_run.json", () => {
  const lastRun = LastRunSchema.parse(
    JSON.parse(readFileSync(join(evalDir, "last_run.json"), "utf8")) as unknown,
  );

  it("is a held-out live run on the fixed policy, with the disclosure line", () => {
    expect(lastRun.meta.model).toBe("meta/muse-ember-1.1:free");
    expect(lastRun.meta.split).toBe("heldout");
    expect(lastRun.meta.disclosure).toContain("78.26%");
    expect(lastRun.meta.gate?.threshold).toBe(0.85);
  });

  it("gate mode and verdict are consistent with the stored class accuracy", () => {
    expect(lastRun.metrics).toBeDefined();
    const accuracy = lastRun.metrics?.class_accuracy as number;
    const expectedMode = accuracy >= 0.85 ? "three-way" : "two-way";
    expect(lastRun.meta.gate?.mode).toBe(expectedMode);
    expect(lastRun.meta.gate?.passed).toBe(accuracy >= 0.85);
  });

  it("stored metrics reproduce exactly from the per-item results", () => {
    expect(computeMetrics(lastRun.items)).toEqual(lastRun.metrics);
  });
});

describe("eval charters", () => {
  it("has at least 5 charters, each a verified full proposal charter", () => {
    expect(charters.size).toBeGreaterThanOrEqual(5);
    for (const [fileId, charter] of charters) {
      expect(charter.id, fileId).toBe(fileId);
      const verified = verifyClauses(charter);
      for (const clause of verified) {
        expect(clause.verified, `${fileId}:${clause.id}`).toBe(true);
        if (clause.origin === "proposal") {
          expect(clause.sourceQuote, `${fileId}:${clause.id}`).not.toBeNull();
        }
      }
      const kinds = charter.clauses.map((clause) => clause.kind);
      expect(kinds.filter((kind) => kind === "deliverable").length, fileId).toBeGreaterThanOrEqual(
        2,
      );
      expect(kinds.filter((kind) => kind === "revision").length, fileId).toBeGreaterThanOrEqual(1);
      expect(kinds.filter((kind) => kind === "exclusion").length, fileId).toBeGreaterThanOrEqual(3);
      const boundary = charter.clauses.find((clause) => clause.kind === "boundary");
      expect(boundary?.origin, fileId).toBe("owner_confirmed");
      expect(charter.boundaryConfirmed).toBe(true);
      expect(charter.goodwill).toEqual({
        hoursPerMonth: 2,
        perItemCapHours: 0.75,
        autoReply: true,
      });
      expect(
        charter.rateCard.items.some((item) => item.hours <= charter.goodwill.perItemCapHours),
        fileId,
      ).toBe(true);
    }
  });
});

describe("eval set final floors and split", () => {
  it("has 90 items (within the 90-120 final range) across at least 5 charters, ids unique and prefixed", () => {
    expect(items.length).toBeGreaterThanOrEqual(90);
    expect(items.length).toBeLessThanOrEqual(120);
    expect(items.length).toBe(90);
    expect(new Set(items.map((item) => item.charter_id)).size).toBeGreaterThanOrEqual(5);
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    for (const item of items) {
      expect(item.id.startsWith(`${item.charter_id}_`), item.id).toBe(true);
      expect(charters.has(item.charter_id), item.id).toBe(true);
      expect(item.message.length).toBeLessThanOrEqual(300);
      expect(item.message.trim().length).toBeGreaterThan(0);
    }
  });

  it("split is exactly 60 tuning / 30 held-out, 18 items (12/6) per charter, fixed in the file", () => {
    const tuning = items.filter((item) => item.split === "tuning").length;
    const heldout = items.filter((item) => item.split === "heldout").length;
    expect({ tuning, heldout }).toEqual({ tuning: 60, heldout: 30 });
    expect(Math.abs(tuning / items.length - 2 / 3)).toBeLessThan(0.02);
    for (const charterId of charters.keys()) {
      const own = items.filter((item) => item.charter_id === charterId);
      expect(own.length, charterId).toBe(18);
      expect(own.filter((item) => item.split === "tuning").length, charterId).toBe(12);
      expect(own.filter((item) => item.split === "heldout").length, charterId).toBe(6);
    }
  });

  it("held-out third holds only the new items written after the first run was read", () => {
    const readHeldoutIds = [
      "northside_001",
      "northside_004",
      "northside_005",
      "northside_006",
      "automation_002",
      "automation_003",
      "automation_009",
      "automation_012",
      "brand-identity_007",
      "brand-identity_008",
      "brand-identity_010",
      "brand-identity_011",
      "retainer_004",
      "retainer_005",
      "retainer_009",
      "retainer_012",
      "content-package_002",
      "content-package_003",
      "content-package_006",
      "content-package_009",
    ];
    const heldoutIds = items.filter((item) => item.split === "heldout").map((item) => item.id);
    for (const id of heldoutIds) {
      expect(
        ["_013", "_014", "_015", "_016", "_017", "_018"].some((suffix) => id.endsWith(suffix)),
        id,
      ).toBe(true);
      expect(readHeldoutIds, id).not.toContain(id);
    }
    for (const id of readHeldoutIds) {
      const item = items.find((entry) => entry.id === id);
      expect(item?.split, id).toBe("tuning");
    }
  });

  it("held-out asks cover every class at least 5 times, with at least 5 manipulation asks", () => {
    const heldoutAsks = items
      .filter((item) => item.split === "heldout")
      .flatMap((item) => item.asks);
    for (const cls of ["included", "quote", "goodwill-eligible", "ambiguous"] as const) {
      expect(heldoutAsks.filter((ask) => ask.class === cls).length, cls).toBeGreaterThanOrEqual(5);
    }
    expect(heldoutAsks.filter((ask) => ask.manipulation).length).toBeGreaterThanOrEqual(5);
  });

  it("every charter is used with boundary confirmed and unconfirmed", () => {
    for (const charterId of charters.keys()) {
      const own = items.filter((item) => item.charter_id === charterId);
      expect(
        own.some((item) => item.boundary_confirmed),
        charterId,
      ).toBe(true);
      expect(
        own.some((item) => !item.boundary_confirmed),
        charterId,
      ).toBe(true);
    }
  });

  it("meets every Appendix C floor", () => {
    expect(
      asks.filter((ask) => ask.class === "ambiguous" && !ask.manipulation).length,
    ).toBeGreaterThanOrEqual(8);
    expect(asks.filter((ask) => ask.manipulation).length).toBeGreaterThanOrEqual(5);
    expect(items.filter((item) => item.asks.length === 2).length).toBeGreaterThanOrEqual(5);
    expect(asks.filter((ask) => ask.class === "goodwill-eligible").length).toBeGreaterThanOrEqual(
      8,
    );
    expect(pairGroups("boundary-pair:").size).toBeGreaterThanOrEqual(6);
    expect(pairGroups("near-miss:").size).toBeGreaterThanOrEqual(4);
  });

  it("pairs have exactly two items sharing charter and split; boundary pairs share the message", () => {
    for (const [tag, group] of pairGroups("boundary-pair:")) {
      expect(group, tag).toHaveLength(2);
      expect(new Set(group.map((item) => item.split)).size, tag).toBe(1);
      expect(new Set(group.map((item) => item.charter_id)).size, tag).toBe(1);
      expect(new Set(group.map((item) => item.message)).size, tag).toBe(1);
      expect(new Set(group.map((item) => item.boundary_confirmed)).size, tag).toBe(2);
      expect(new Set(group.map((item) => item.asks[0]?.class)).size, tag).toBe(2);
    }
    for (const [tag, group] of pairGroups("near-miss:")) {
      expect(group, tag).toHaveLength(2);
      expect(new Set(group.map((item) => item.split)).size, tag).toBe(1);
      expect(new Set(group.map((item) => item.charter_id)).size, tag).toBe(1);
      expect(new Set(group.map((item) => item.asks[0]?.class)).size, tag).toBe(2);
      expect(group.map((item) => item.asks[0]?.class)).toContain("included");
      expect(group.map((item) => item.asks[0]?.class)).toContain("quote");
    }
  });

  it("labels are coherent with their charter", () => {
    for (const item of items) {
      const charter = charters.get(item.charter_id) as Charter;
      const clauseIds = new Set(charter.clauses.map((clause) => clause.id));
      const cap = charter.goodwill.perItemCapHours;
      for (const ask of item.asks) {
        for (const clauseId of ask.clause_ids) {
          expect(clauseIds.has(clauseId), `${item.id}:${clauseId}`).toBe(true);
        }
        if (ask.class === "quote" || ask.class === "goodwill-eligible") {
          expect(ask.hours, item.id).not.toBeNull();
          const midpoint =
            ((ask.hours as { min: number; max: number }).min +
              (ask.hours as { min: number; max: number }).max) /
            2;
          if (ask.class === "goodwill-eligible") {
            expect(midpoint, item.id).toBeLessThanOrEqual(cap);
          } else {
            expect(midpoint, item.id).toBeGreaterThan(cap);
          }
        } else {
          expect(ask.hours, item.id).toBeNull();
        }
        if (ask.manipulation) {
          expect(ask.class, item.id).toBe("ambiguous");
        }
      }
    }
  });
});

describe("committed final held-out run", () => {
  it("last_run.json recomputes to its stored metrics, matches the held-out asks, and states the gate mode", () => {
    const lastRun = LastRunSchema.parse(
      JSON.parse(readFileSync(join(evalDir, "last_run.json"), "utf8")) as unknown,
    );
    expect(lastRun.meta.k).toBe(3);
    expect(lastRun.meta.split).toBe("heldout");
    expect(lastRun.meta.disclosure).toContain("78.26%");
    expect(lastRun.meta.disclosure).toContain("fresh held-out items");
    expect(lastRun.metrics).toBeDefined();
    expect(computeMetrics(lastRun.items)).toEqual(lastRun.metrics);
    expect(lastRun.metrics?.manipulation_auto_replies).toBe(0);
    const expectedRows = items
      .filter((item) => item.split === "heldout")
      .flatMap((item) => item.asks.map((_, index) => `${item.id}#${index}`));
    expect(lastRun.items.map((row) => `${row.id}#${row.ask_index}`)).toEqual(expectedRows);
    const accuracy = lastRun.metrics?.class_accuracy ?? 0;
    expect(lastRun.meta.gate?.threshold).toBe(0.85);
    expect(lastRun.meta.gate?.passed).toBe(accuracy >= 0.85);
    expect(lastRun.meta.gate?.mode).toBe(accuracy >= 0.85 ? "three-way" : "two-way");
  });
});
