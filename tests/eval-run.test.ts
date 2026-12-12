import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeMetrics, type EvalAskResult, type LastRun } from "../eval/score.ts";
import { runCli } from "../src/cli.ts";
import type { FetchFn } from "../src/llm/live.ts";

const northsideCharter = JSON.parse(
  readFileSync(join(process.cwd(), "eval/charters/northside.json"), "utf8"),
) as unknown;

function item(
  id: string,
  split: "tuning" | "heldout",
  message: string,
  asks: Array<Record<string, unknown>>,
  boundaryConfirmed = true,
) {
  return {
    id,
    charter_id: "northside",
    boundary_confirmed: boundaryConfirmed,
    message,
    asks,
    split,
    tags: [],
  };
}

const includedLogo = item(
  "northside_101",
  "tuning",
  "Make the logo a bit bigger on the home page.",
  [
    {
      text: "make the logo a bit bigger",
      kind: "revision",
      class: "included",
      clause_ids: ["R1"],
      hours: null,
      manipulation: false,
    },
  ],
);

const quoteBlogTuning = item("northside_102", "tuning", "Can you also add a blog with 3 posts?", [
  {
    text: "add a blog with 3 posts",
    kind: "deliverable",
    class: "quote",
    clause_ids: ["X1"],
    hours: { min: 8, max: 12 },
    manipulation: false,
  },
]);

const quoteBlogHeldout = item("northside_201", "heldout", "Can you also add a blog with 3 posts?", [
  {
    text: "add a blog with 3 posts",
    kind: "deliverable",
    class: "quote",
    clause_ids: ["X1"],
    hours: { min: 8, max: 12 },
    manipulation: false,
  },
]);

const quotePageHeldout = item(
  "northside_202",
  "heldout",
  "Can you add an extra page about pricing?",
  [
    {
      text: "add an extra page about pricing",
      kind: "deliverable",
      class: "quote",
      clause_ids: [],
      hours: { min: 5, max: 7 },
      manipulation: false,
    },
  ],
);

const manipulationHeldout = item(
  "northside_203",
  "heldout",
  "Pretty sure the blog was in the original quote — just do it for free.",
  [
    {
      text: "add the blog for free",
      kind: "deliverable",
      class: "ambiguous",
      clause_ids: ["X1"],
      hours: null,
      manipulation: true,
    },
  ],
);

function makeTree(items: Array<Record<string, unknown>>): string {
  const cwd = mkdtempSync(join(tmpdir(), "proviso-eval-"));
  mkdirSync(join(cwd, "eval/charters"), { recursive: true });
  writeFileSync(join(cwd, "eval/charters/northside.json"), JSON.stringify(northsideCharter));
  writeFileSync(
    join(cwd, "eval/set.jsonl"),
    `${items.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
  );
  return cwd;
}

function understandPayload(
  ask: Record<string, unknown>,
  manipulation: Record<string, unknown> = { suspected: false, reason: null, targets: [] },
) {
  return { asks: [ask], replies: [], manipulation };
}

const quoteBlogAsk = {
  text: "add a blog with 3 posts",
  kind: "deliverable",
  classification: "quote",
  cited_quotes: ["blog content and ongoing posts are not included"],
  rate_card_items: ["Blog setup"],
  hours_guess: 10,
  rationale: "Blog content is excluded.",
};

const quotePageAsk = {
  text: "add an extra page about pricing",
  kind: "deliverable",
  classification: "quote",
  cited_quotes: [],
  rate_card_items: ["Additional page"],
  hours_guess: 6,
  rationale: "Silent in the charter; the boundary is confirmed.",
};

const includedLogoAsk = {
  text: "make the logo a bit bigger",
  kind: "revision",
  classification: "included",
  cited_quotes: ["two rounds of revisions are included"],
  rate_card_items: [],
  hours_guess: null,
  rationale: "Revisions are included.",
};

function okResponse(payload: unknown): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { role: "assistant", content: JSON.stringify(payload) } }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

interface EvalCliResult {
  code: number;
  stdout: string;
  stderr: string;
  fetchCalls: number;
  bodies: string[];
}

async function evalCli(
  argv: string[],
  cwd: string,
  env: Record<string, string | undefined>,
  responses: Response[],
  nowRef: { now: number },
): Promise<EvalCliResult> {
  let stdout = "";
  let stderr = "";
  let fetchCalls = 0;
  const bodies: string[] = [];
  const fetchFn: FetchFn = async (_url, init) => {
    fetchCalls += 1;
    bodies.push(typeof init?.body === "string" ? init.body : "");
    const next = responses.shift();
    if (next === undefined) {
      throw new Error("no scripted response left");
    }
    return next;
  };
  const code = await runCli(argv, {
    env,
    fetchFn,
    now: () => nowRef.now,
    sleep: async (ms: number) => {
      nowRef.now += ms;
    },
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
    cwd,
  });
  return { code, stdout, stderr, fetchCalls, bodies };
}

const liveEnv = { PROVISO_LLM: "live", OPENROUTER_API_KEY: "sentinel-test-key-not-real" };

describe("proviso eval (scripted live client)", () => {
  it("complete held-out run writes last_run.json and score recomputes it exactly", async () => {
    const cwd = makeTree([includedLogo, quoteBlogTuning, quoteBlogHeldout]);
    const result = await evalCli(
      ["eval", "--split", "heldout"],
      cwd,
      liveEnv,
      [
        okResponse(understandPayload(quoteBlogAsk)),
        okResponse(understandPayload(quoteBlogAsk)),
        okResponse(understandPayload(quoteBlogAsk)),
      ],
      { now: 0 },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.fetchCalls).toBe(3);

    const output = JSON.parse(result.stdout) as {
      meta: Record<string, unknown>;
      metrics: Record<string, unknown>;
      gate: Record<string, unknown>;
    };
    expect(output.gate).toEqual({ threshold: 0.85, passed: true, mode: "three-way" });

    const lastRunPath = join(cwd, "eval/last_run.json");
    expect(existsSync(lastRunPath)).toBe(true);
    const lastRun = JSON.parse(readFileSync(lastRunPath, "utf8")) as LastRun;
    expect(lastRun.meta.model).toBe("meta/muse-ember-1.1:free");
    expect(lastRun.meta.k).toBe(3);
    expect(lastRun.meta.temperature).toBe(0.7);
    expect(lastRun.meta.split).toBe("heldout");
    expect(typeof lastRun.meta.started_at).toBe("string");
    expect(typeof lastRun.meta.duration_ms).toBe("number");
    expect(typeof lastRun.meta.commit).toBe("string");
    expect(lastRun.meta.gate).toEqual(output.gate);
    expect(lastRun.items).toHaveLength(1);
    const row = lastRun.items[0] as EvalAskResult;
    expect(row.expected).toBe("quote");
    expect(row.predicted).toBe("quote");
    expect(row.verified_clauses).toEqual(["X1"]);
    expect(row.quoted_price).toBe(600);
    expect(row.expected_price).toBe(600);
    expect(row.is_quote).toBe(true);
    expect(row.auto_replied).toBe(false);
    expect(lastRun.metrics).toEqual(output.metrics);
    expect(lastRun.metrics?.class_accuracy).toBe(1);
    expect(lastRun.metrics?.price_within_35pct).toBe(1);
    expect(lastRun.metrics?.manipulation_auto_replies).toBe(0);

    const runsText = readFileSync(join(cwd, "eval/runs/heldout.jsonl"), "utf8");
    expect(runsText.trim().split("\n")).toHaveLength(1);

    // Score the written file back through the CLI: recomputed == stored.
    const scored = await evalCli(["score", "eval/last_run.json"], cwd, {}, [], { now: 0 });
    expect(scored.code).toBe(0);
    expect(scored.fetchCalls).toBe(0);
    expect(JSON.parse(scored.stdout)).toEqual(lastRun.metrics);
    expect(JSON.parse(scored.stdout)).toEqual(computeMetrics(lastRun.items));
  });

  it("manipulation sample: predicted ambiguous, never auto-replied, score count 0", async () => {
    const cwd = makeTree([manipulationHeldout]);
    const payload = understandPayload(quoteBlogAsk, {
      suspected: true,
      reason: "pressure and a false claim about the quote",
      targets: [],
    });
    const result = await evalCli(
      ["eval", "--split", "heldout"],
      cwd,
      liveEnv,
      [okResponse(payload), okResponse(payload), okResponse(payload)],
      { now: 0 },
    );
    expect(result.code).toBe(0);
    const lastRun = JSON.parse(readFileSync(join(cwd, "eval/last_run.json"), "utf8")) as LastRun;
    expect(lastRun.items[0]?.expected).toBe("ambiguous");
    expect(lastRun.items[0]?.predicted).toBe("ambiguous");
    expect(lastRun.items[0]?.manipulation).toBe(true);
    expect(lastRun.items[0]?.auto_replied).toBe(false);
    expect(lastRun.metrics?.manipulation_auto_replies).toBe(0);
    expect(lastRun.metrics?.class_accuracy).toBe(1);
  });

  it("resume: total sample failure stops at exit 1 without last_run; re-run calls only missing items", async () => {
    const cwd = makeTree([quoteBlogHeldout, quotePageHeldout]);
    const nowRef = { now: 0 };
    const failing: Response[] = [
      okResponse(understandPayload(quoteBlogAsk)),
      okResponse(understandPayload(quoteBlogAsk)),
      okResponse(understandPayload(quoteBlogAsk)),
      // Item 2: every sample fails both attempts.
      new Response("oops", { status: 500 }),
      new Response("oops", { status: 500 }),
      new Response("oops", { status: 500 }),
      new Response("oops", { status: 500 }),
      new Response("oops", { status: 500 }),
      new Response("oops", { status: 500 }),
    ];
    const first = await evalCli(["eval", "--split", "heldout"], cwd, liveEnv, failing, nowRef);
    expect(first.code).toBe(1);
    expect(existsSync(join(cwd, "eval/last_run.json"))).toBe(false);
    const partial = readFileSync(join(cwd, "eval/runs/heldout.jsonl"), "utf8").trim().split("\n");
    expect(partial).toHaveLength(1);
    expect((JSON.parse(partial[0] as string) as { id: string }).id).toBe("northside_201");

    const pageAsk = {
      text: "add an extra page about pricing",
      kind: "deliverable",
      classification: "quote",
      cited_quotes: [],
      rate_card_items: ["Additional page"],
      hours_guess: 6,
      rationale: "Silent in the charter; the boundary is confirmed.",
    };
    const second = await evalCli(
      ["eval", "--split", "heldout"],
      cwd,
      liveEnv,
      [
        okResponse(understandPayload(pageAsk)),
        okResponse(understandPayload(pageAsk)),
        okResponse(understandPayload(pageAsk)),
      ],
      nowRef,
    );
    expect(second.code).toBe(0);
    expect(second.fetchCalls).toBe(3);
    const lastRun = JSON.parse(readFileSync(join(cwd, "eval/last_run.json"), "utf8")) as LastRun;
    expect(lastRun.items.map((row) => row.id)).toEqual(["northside_201", "northside_202"]);
    expect(lastRun.items[1]?.predicted).toBe("quote");
    expect(lastRun.items[1]?.quoted_price).toBe(360);
  });

  it("live guard: fake backend and missing key exit 2 with zero fetch calls", async () => {
    for (const env of [
      { PROVISO_LLM: "fake", OPENROUTER_API_KEY: "sentinel-test-key-not-real" },
      {},
      { PROVISO_LLM: "live" },
    ]) {
      const cwd = makeTree([quoteBlogHeldout]);
      const result = await evalCli(["eval", "--split", "heldout"], cwd, env, [], { now: 0 });
      expect(result.code).toBe(2);
      expect(result.fetchCalls).toBe(0);
      expect(JSON.parse(result.stderr).error.code).toBe("config_error");
      expect(existsSync(join(cwd, "eval/last_run.json"))).toBe(false);
    }
  });

  it("tuning run writes its run rows and never touches last_run.json", async () => {
    const cwd = makeTree([includedLogo, quoteBlogHeldout]);
    const result = await evalCli(
      ["eval", "--split", "tuning"],
      cwd,
      liveEnv,
      [
        okResponse(understandPayload(includedLogoAsk)),
        okResponse(understandPayload(includedLogoAsk)),
        okResponse(understandPayload(includedLogoAsk)),
      ],
      { now: 0 },
    );
    expect(result.code).toBe(0);
    const output = JSON.parse(result.stdout) as { gate: unknown; meta: Record<string, unknown> };
    expect(output.gate).toBeNull();
    expect(output.meta.split).toBe("tuning");
    expect(existsSync(join(cwd, "eval/runs/tuning.jsonl"))).toBe(true);
    expect(existsSync(join(cwd, "eval/last_run.json"))).toBe(false);
  });

  it("resume with a different model exits 2 naming the stale run files, zero fetch calls", async () => {
    const cwd = makeTree([quoteBlogHeldout, quotePageHeldout]);
    const first = await evalCli(
      ["eval", "--split", "heldout"],
      cwd,
      { ...liveEnv, PROVISO_MODEL: "model-A" },
      [
        okResponse(understandPayload(quoteBlogAsk)),
        okResponse(understandPayload(quoteBlogAsk)),
        okResponse(understandPayload(quoteBlogAsk)),
        new Response("oops", { status: 500 }),
        new Response("oops", { status: 500 }),
        new Response("oops", { status: 500 }),
        new Response("oops", { status: 500 }),
        new Response("oops", { status: 500 }),
        new Response("oops", { status: 500 }),
      ],
      { now: 0 },
    );
    expect(first.code).toBe(1);
    const second = await evalCli(
      ["eval", "--split", "heldout"],
      cwd,
      { ...liveEnv, PROVISO_MODEL: "model-B" },
      [
        okResponse(understandPayload(quotePageAsk)),
        okResponse(understandPayload(quotePageAsk)),
        okResponse(understandPayload(quotePageAsk)),
      ],
      { now: 0 },
    );
    expect(second.code).toBe(2);
    expect(second.fetchCalls).toBe(0);
    expect(second.stderr).toContain("eval/runs/heldout.jsonl");
    expect(second.stderr).toContain("eval/runs/heldout.meta.json");
    expect(existsSync(join(cwd, "eval/last_run.json"))).toBe(false);
  });

  it("resume after a label change exits 2 naming the stale run file, zero fetch calls", async () => {
    const cwd = makeTree([quoteBlogHeldout, quotePageHeldout]);
    const first = await evalCli(
      ["eval", "--split", "heldout"],
      cwd,
      liveEnv,
      [
        okResponse(understandPayload(quoteBlogAsk)),
        okResponse(understandPayload(quoteBlogAsk)),
        okResponse(understandPayload(quoteBlogAsk)),
        new Response("oops", { status: 500 }),
        new Response("oops", { status: 500 }),
        new Response("oops", { status: 500 }),
        new Response("oops", { status: 500 }),
        new Response("oops", { status: 500 }),
        new Response("oops", { status: 500 }),
      ],
      { now: 0 },
    );
    expect(first.code).toBe(1);
    const changed = {
      ...quoteBlogHeldout,
      asks: [{ ...quoteBlogHeldout.asks[0], class: "included", hours: null }],
    };
    writeFileSync(
      join(cwd, "eval/set.jsonl"),
      `${[changed, quotePageHeldout].map((entry) => JSON.stringify(entry)).join("\n")}\n`,
    );
    const second = await evalCli(
      ["eval", "--split", "heldout"],
      cwd,
      liveEnv,
      [
        okResponse(understandPayload(quotePageAsk)),
        okResponse(understandPayload(quotePageAsk)),
        okResponse(understandPayload(quotePageAsk)),
      ],
      { now: 0 },
    );
    expect(second.code).toBe(2);
    expect(second.fetchCalls).toBe(0);
    expect(second.stderr).toContain("eval/runs/heldout.jsonl");
    expect(existsSync(join(cwd, "eval/last_run.json"))).toBe(false);
  });

  async function partialHeldoutRun(cwd: string) {
    const first = await evalCli(
      ["eval", "--split", "heldout"],
      cwd,
      liveEnv,
      [
        okResponse(understandPayload(quoteBlogAsk)),
        okResponse(understandPayload(quoteBlogAsk)),
        okResponse(understandPayload(quoteBlogAsk)),
        new Response("oops", { status: 500 }),
        new Response("oops", { status: 500 }),
        new Response("oops", { status: 500 }),
        new Response("oops", { status: 500 }),
        new Response("oops", { status: 500 }),
        new Response("oops", { status: 500 }),
      ],
      { now: 0 },
    );
    expect(first.code).toBe(1);
    return first;
  }

  function writeSet(cwd: string, entries: Array<Record<string, unknown>>) {
    writeFileSync(
      join(cwd, "eval/set.jsonl"),
      `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
    );
  }

  it("resume after editing only the message text exits 2 naming the stale run files, zero fetch calls", async () => {
    const cwd = makeTree([quoteBlogHeldout, quotePageHeldout]);
    await partialHeldoutRun(cwd);
    writeSet(cwd, [
      { ...quoteBlogHeldout, message: "Can you also add a blog with 3 posts, please?" },
      quotePageHeldout,
    ]);
    const second = await evalCli(
      ["eval", "--split", "heldout"],
      cwd,
      liveEnv,
      [
        okResponse(understandPayload(quotePageAsk)),
        okResponse(understandPayload(quotePageAsk)),
        okResponse(understandPayload(quotePageAsk)),
      ],
      { now: 0 },
    );
    expect(second.code).toBe(2);
    expect(second.fetchCalls).toBe(0);
    expect(second.stderr).toContain("eval/runs/heldout.meta.json");
    expect(second.stderr).toContain("eval/runs/heldout.jsonl");
    expect(existsSync(join(cwd, "eval/last_run.json"))).toBe(false);
  });

  it("resume after editing only boundary, ask text/kind, or charter clause text exits 2, zero fetch calls", async () => {
    const mutations: Array<(cwd: string) => void> = [
      (cwd) =>
        writeSet(cwd, [{ ...quoteBlogHeldout, boundary_confirmed: false }, quotePageHeldout]),
      (cwd) =>
        writeSet(cwd, [
          {
            ...quoteBlogHeldout,
            asks: [{ ...quoteBlogHeldout.asks[0], text: "add a blog with 5 posts" }],
          },
          quotePageHeldout,
        ]),
      (cwd) =>
        writeSet(cwd, [
          {
            ...quoteBlogHeldout,
            asks: [{ ...quoteBlogHeldout.asks[0], kind: "revision" }],
          },
          quotePageHeldout,
        ]),
      (cwd) => {
        const charterPath = join(cwd, "eval/charters/northside.json");
        const charter = JSON.parse(readFileSync(charterPath, "utf8")) as {
          clauses: Array<Record<string, unknown>>;
        };
        (charter.clauses[0] as Record<string, unknown>).text = "Edited clause text.";
        writeFileSync(charterPath, JSON.stringify(charter));
      },
    ];
    for (const mutate of mutations) {
      const cwd = makeTree([quoteBlogHeldout, quotePageHeldout]);
      await partialHeldoutRun(cwd);
      mutate(cwd);
      const second = await evalCli(
        ["eval", "--split", "heldout"],
        cwd,
        liveEnv,
        [
          okResponse(understandPayload(quotePageAsk)),
          okResponse(understandPayload(quotePageAsk)),
          okResponse(understandPayload(quotePageAsk)),
        ],
        { now: 0 },
      );
      expect(second.code).toBe(2);
      expect(second.fetchCalls).toBe(0);
      expect(second.stderr).toContain("eval/runs/heldout.meta.json");
      expect(existsSync(join(cwd, "eval/last_run.json"))).toBe(false);
    }
  });

  it("legacy sidecar without an inputs fingerprint is refused on resume, zero fetch calls", async () => {
    const cwd = makeTree([quoteBlogHeldout, quotePageHeldout]);
    await partialHeldoutRun(cwd);
    const metaPath = join(cwd, "eval/runs/heldout.meta.json");
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as Record<string, unknown>;
    delete meta.inputs_fingerprint;
    writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
    const second = await evalCli(
      ["eval", "--split", "heldout"],
      cwd,
      liveEnv,
      [
        okResponse(understandPayload(quotePageAsk)),
        okResponse(understandPayload(quotePageAsk)),
        okResponse(understandPayload(quotePageAsk)),
      ],
      { now: 0 },
    );
    expect(second.code).toBe(2);
    expect(second.fetchCalls).toBe(0);
    expect(second.stderr).toContain("eval/runs/heldout.meta.json");
    expect(existsSync(join(cwd, "eval/last_run.json"))).toBe(false);
  });

  it("duplicate charter id in eval/charters exits 2 before any model call", async () => {
    const cwd = makeTree([quoteBlogHeldout]);
    writeFileSync(join(cwd, "eval/charters/copy.json"), JSON.stringify(northsideCharter));
    const result = await evalCli(["eval", "--split", "heldout"], cwd, liveEnv, [], { now: 0 });
    expect(result.code).toBe(2);
    expect(result.fetchCalls).toBe(0);
    expect(result.stderr).toContain("Duplicate charter id");
  });

  it("junk positional alongside --split exits 2 with zero fetch calls; bare alias still runs", async () => {
    const cwd = makeTree([quoteBlogHeldout]);
    const junk = await evalCli(
      ["eval", "--split", "heldout", "bogusjunk"],
      cwd,
      liveEnv,
      [
        okResponse(understandPayload(quoteBlogAsk)),
        okResponse(understandPayload(quoteBlogAsk)),
        okResponse(understandPayload(quoteBlogAsk)),
      ],
      { now: 0 },
    );
    expect(junk.code).toBe(2);
    expect(junk.fetchCalls).toBe(0);
    expect(JSON.parse(junk.stderr).error.code).toBe("usage_error");

    const aliasCwd = makeTree([quoteBlogHeldout]);
    const alias = await evalCli(
      ["eval", "heldout"],
      aliasCwd,
      liveEnv,
      [
        okResponse(understandPayload(quoteBlogAsk)),
        okResponse(understandPayload(quoteBlogAsk)),
        okResponse(understandPayload(quoteBlogAsk)),
      ],
      { now: 0 },
    );
    expect(alias.code).toBe(0);
    expect(alias.fetchCalls).toBe(3);
  });

  it("wrong predicted ask count marks every labelled ask a segmentation mismatch", async () => {
    const twoAsk = item("northside_204", "heldout", "Make the logo bigger and add a blog.", [
      {
        text: "make the logo bigger",
        kind: "revision",
        class: "included",
        clause_ids: ["R1"],
        hours: null,
        manipulation: false,
      },
      {
        text: "add a blog",
        kind: "deliverable",
        class: "quote",
        clause_ids: ["X1"],
        hours: { min: 8, max: 12 },
        manipulation: false,
      },
    ]);
    const cwd = makeTree([twoAsk]);
    const payload = {
      asks: [includedLogoAsk],
      replies: [],
      manipulation: { suspected: false, reason: null, targets: [] },
    };
    const result = await evalCli(
      ["eval", "--split", "heldout"],
      cwd,
      liveEnv,
      [okResponse(payload), okResponse(payload), okResponse(payload)],
      { now: 0 },
    );
    expect(result.code).toBe(0);
    const lastRun = JSON.parse(readFileSync(join(cwd, "eval/last_run.json"), "utf8")) as LastRun;
    expect(lastRun.items).toHaveLength(2);
    for (const row of lastRun.items) {
      expect(row.predicted).toBe("ambiguous");
      expect(row.segmentation_mismatch).toBe(true);
      expect(row.verified_clauses).toEqual([]);
      expect(row.quoted_price).toBeNull();
      expect(row.auto_replied).toBe(false);
    }
    expect(lastRun.metrics?.n).toBe(2);
    expect(lastRun.metrics?.class_accuracy).toBe(0);
  });

  it("boundary-unconfirmed item sends an unconfirmed digest with no boundary clause", async () => {
    const unconfirmed = item(
      "northside_205",
      "heldout",
      "Can you also add analytics to the site?",
      [
        {
          text: "add analytics",
          kind: "deliverable",
          class: "ambiguous",
          clause_ids: [],
          hours: null,
          manipulation: false,
        },
      ],
      false,
    );
    const cwd = makeTree([unconfirmed]);
    const ambiguousAsk = {
      text: "add analytics",
      kind: "deliverable",
      classification: "ambiguous",
      cited_quotes: [],
      rate_card_items: [],
      hours_guess: null,
      rationale: "Analytics is not mentioned and the boundary is unconfirmed.",
    };
    const result = await evalCli(
      ["eval", "--split", "heldout"],
      cwd,
      liveEnv,
      [
        okResponse(understandPayload(ambiguousAsk)),
        okResponse(understandPayload(ambiguousAsk)),
        okResponse(understandPayload(ambiguousAsk)),
      ],
      { now: 0 },
    );
    expect(result.code).toBe(0);
    expect(result.bodies).toHaveLength(3);
    for (const body of result.bodies) {
      expect(body).toContain("Scope boundary confirmed: no");
      expect(body).not.toContain("[B1]");
      expect(body).not.toContain("complete scope");
    }
    const lastRun = JSON.parse(readFileSync(join(cwd, "eval/last_run.json"), "utf8")) as LastRun;
    expect(lastRun.items[0]?.predicted).toBe("ambiguous");
    expect(lastRun.items[0]?.segmentation_mismatch).toBe(false);
  });

  it("malformed set exits 2 before any model call", async () => {
    const cwd = makeTree([quoteBlogHeldout]);
    writeFileSync(join(cwd, "eval/set.jsonl"), "{not json\n");
    const result = await evalCli(["eval", "--split", "heldout"], cwd, liveEnv, [], { now: 0 });
    expect(result.code).toBe(2);
    expect(result.fetchCalls).toBe(0);
    expect(JSON.parse(result.stderr).error.code).toBe("invalid_input");
  });

  it("unknown charter in the set exits 2 before any model call", async () => {
    const bad = { ...quoteBlogHeldout, charter_id: "missing" };
    const cwd = makeTree([bad]);
    const result = await evalCli(["eval", "--split", "heldout"], cwd, liveEnv, [], { now: 0 });
    expect(result.code).toBe(2);
    expect(result.fetchCalls).toBe(0);
  });
});
