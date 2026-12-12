import { execFileSync } from "node:child_process";
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli.ts";
import type { Charter } from "../src/core/schemas.ts";
import { CharterSchema } from "../src/core/schemas.ts";
import type { FetchFn } from "../src/llm/live.ts";

const dir = mkdtempSync(join(tmpdir(), "proviso-cli-"));

function writeJson(name: string, value: unknown): string {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(value));
  return path;
}

const baseCharter: Charter = {
  id: "northside",
  project: "Northside Dental",
  client: "Northside Dental",
  currency: "USD",
  sourceText:
    "a five-page website (Home, About, Services, Team, Contact). booking through an embedded scheduler. two rounds of revisions are included. blog content and ongoing posts are not included.",
  clauses: [
    {
      id: "D1",
      kind: "deliverable",
      text: "Five pages",
      sourceQuote: "a five-page website (Home, About, Services, Team, Contact)",
      origin: "proposal",
      verified: true,
    },
    {
      id: "R1",
      kind: "revision",
      text: "Two rounds of revisions are included",
      sourceQuote: "two rounds of revisions are included",
      origin: "proposal",
      verified: true,
    },
    {
      id: "X1",
      kind: "exclusion",
      text: "Blog excluded",
      sourceQuote: "blog content and ongoing posts are not included",
      origin: "proposal",
      verified: true,
    },
  ],
  rateCard: {
    hourlyRate: 60,
    items: [
      { name: "Blog setup", hours: 10 },
      { name: "Contact-detail change", hours: 0.5 },
    ],
  },
  goodwill: { hoursPerMonth: 2, perItemCapHours: 0.75, autoReply: true },
  voice: { styleNotes: "", sample: "" },
  boundaryConfirmed: true,
};

const decideInput = {
  id: "ask_1",
  messageId: "msg_1",
  text: "add a blog with 3 posts",
  kind: "deliverable",
  votes: ["quote", "quote", "quote"],
  winningClass: "quote",
  confidence: 1,
  manipulation: { suspected: false, reason: null, targets: [] },
  citedQuotes: ["blog content and ongoing posts are not included"],
  rateCardItems: ["Blog setup"],
  hoursGuess: 10,
};

// A 0.5h rate-card item within the cap: P2 when goodwill remains, P3
// when the 2h/month budget is exhausted — the sensitive case for
// goodwill-given validation below.
const smallDecideInput = {
  ...decideInput,
  text: "change the phone number on the footer",
  kind: "revision",
  citedQuotes: [] as string[],
  rateCardItems: ["Contact-detail change"],
  hoursGuess: 0.5,
};

const expectedDecision = { rule: "P3", action: "quote", by: "policy" };

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
  fetchCalls: number;
}

interface CliTestOptions {
  fetchFn?: FetchFn;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

async function cli(
  argv: string[],
  env: Record<string, string | undefined> = {},
  options: CliTestOptions = {},
): Promise<CliResult> {
  let stdout = "";
  let stderr = "";
  let fetchCalls = 0;
  const code = await runCli(argv, {
    env,
    fetchFn:
      options.fetchFn ??
      (async () => {
        fetchCalls += 1;
        throw new Error("network must not be used");
      }),
    now: options.now,
    sleep: options.sleep,
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
  });
  return { code, stdout, stderr, fetchCalls };
}

const northsidePath = join(process.cwd(), "src/seed/northside.json");
const proposalPath = join(process.cwd(), "src/seed/northside-proposal.txt");

describe("proviso classify on fake (no key)", () => {
  it("blog message: unanimous quote votes, confidence 1, P3, zero fetch calls", async () => {
    const result = await cli([
      "classify",
      "--charter",
      northsidePath,
      "--message",
      "Can you also add a blog with 3 posts?",
    ]);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.fetchCalls).toBe(0);
    const asks = JSON.parse(result.stdout) as Array<Record<string, unknown>>;
    expect(asks).toHaveLength(1);
    expect(asks[0]?.votes).toEqual(["quote", "quote", "quote"]);
    expect(asks[0]?.confidence).toBe(1);
    expect(asks[0]?.grounded).toBe(true);
    expect(asks[0]?.decision).toEqual(expectedDecision);
    const clauses = asks[0]?.clauses as Array<Record<string, unknown>>;
    expect(clauses[0]?.verified).toBe(true);
  });

  it("contact-form message: split vote, confidence 0.67", async () => {
    const result = await cli([
      "classify",
      "--charter",
      northsidePath,
      "--message",
      "Can you add a contact form to the Team page?",
    ]);
    expect(result.code).toBe(0);
    const asks = JSON.parse(result.stdout) as Array<Record<string, unknown>>;
    expect(asks[0]?.votes).toEqual(["quote", "quote", "included"]);
    expect(asks[0]?.confidence).toBe(0.67);
  });

  it("unknown message: exit 1 model_error with empty stdout", async () => {
    const result = await cli([
      "classify",
      "--charter",
      northsidePath,
      "--message",
      "Something with no fixture at all",
    ]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    const error = JSON.parse(result.stderr) as { error: { code: string } };
    expect(error.error.code).toBe("model_error");
  });

  it("supports --flag=value form", async () => {
    const result = await cli([
      "classify",
      `--charter=${northsidePath}`,
      "--message=Can you also add a blog with 3 posts?",
    ]);
    expect(result.code).toBe(0);
  });

  it("a --message value starting with dashes is taken as the value, not a missing flag", async () => {
    // No fake fixture matches this text, so exit 1 model_error proves the
    // value was consumed; a parse failure would exit 2 usage_error.
    const result = await cli([
      "classify",
      "--charter",
      northsidePath,
      "--message",
      "--fix the homepage please",
    ]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stderr).error.code).toBe("model_error");
  });

  it("301-char message exits 2 before any client call", async () => {
    const result = await cli([
      "classify",
      "--charter",
      northsidePath,
      "--message",
      "x".repeat(301),
    ]);
    expect(result.code).toBe(2);
    expect(result.fetchCalls).toBe(0);
    expect(JSON.parse(result.stderr).error.code).toBe("invalid_input");
  });
});

describe("proviso classify on live with a failing sample", () => {
  it("a failed sample is a discarded vote, never a crash: 2 votes, confidence 0.67", async () => {
    const validUnderstand = {
      asks: [
        {
          text: "add a blog with 3 posts",
          kind: "deliverable",
          classification: "quote",
          cited_quotes: ["blog content and ongoing posts are not included"],
          rate_card_items: ["Blog setup"],
          hours_guess: 10,
          rationale: "Excluded.",
        },
      ],
      replies: [],
      manipulation: { suspected: false, reason: null, targets: [] },
    };
    const okResponse = () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: JSON.stringify(validUnderstand) } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    // Sample 0 valid; sample 1 fails both attempts (500); sample 2 valid.
    const queue: Response[] = [
      okResponse(),
      new Response("oops", { status: 500 }),
      new Response("oops", { status: 500 }),
      okResponse(),
    ];
    let calls = 0;
    const fetchFn: FetchFn = async () => {
      calls += 1;
      const next = queue.shift();
      if (next === undefined) {
        throw new Error("no scripted response left");
      }
      return next;
    };
    let now = 0;
    const result = await cli(
      [
        "classify",
        "--charter",
        northsidePath,
        "--message",
        "Can you also add a blog with 3 posts?",
      ],
      { PROVISO_LLM: "live", OPENROUTER_API_KEY: "sentinel-test-key-not-real" },
      {
        fetchFn,
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(calls).toBe(4);
    const asks = JSON.parse(result.stdout) as Array<Record<string, unknown>>;
    expect(asks).toHaveLength(1);
    expect(asks[0]?.votes).toEqual(["quote", "quote"]);
    expect(asks[0]?.confidence).toBe(0.67);
    // insufficientSamples is false with 2 valid samples; that is observable
    // here because P0 (flag) precedes every quote rule when it is true.
    expect(asks[0]?.decision).toEqual({ rule: "P4", action: "quote", by: "policy" });
  });
});

describe("proviso charter on fake", () => {
  it("outputs a valid charter with a verification mark per clause, X1 verified", async () => {
    const result = await cli(["charter", "--text", proposalPath]);
    expect(result.code).toBe(0);
    const charter = CharterSchema.parse(JSON.parse(result.stdout));
    for (const clause of charter.clauses) {
      expect(typeof clause.verified).toBe("boolean");
    }
    expect(charter.clauses.find((c) => c.id === "X1")?.verified).toBe(true);
    expect(charter.boundaryConfirmed).toBe(false);
  });
});

describe("proviso decide (pure)", () => {
  it("canonical {input, charter} prints exactly the Decision, exit 0", async () => {
    const path = writeJson("canonical.json", { input: decideInput, charter: baseCharter });
    const result = await cli(["decide", path]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(expectedDecision);
    expect(result.fetchCalls).toBe(0);
  });

  it("still exits 0 with PROVISO_LLM=live and no key (no client constructed)", async () => {
    const path = writeJson("canonical-live.json", { input: decideInput, charter: baseCharter });
    const result = await cli(["decide", path], { PROVISO_LLM: "live" });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(expectedDecision);
  });

  it("flat shape prints the same Decision", async () => {
    const path = writeJson("flat.json", { ...decideInput, charter: baseCharter });
    const result = await cli(["decide", path]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(expectedDecision);
  });

  it("recorded Ask shape prints the same Decision", async () => {
    const ask = {
      id: "ask_1",
      messageId: "msg_1",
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
      decision: expectedDecision,
      status: "quoted",
      drafts: [],
    };
    const path = writeJson("ask.json", { ...ask, charter: baseCharter });
    const result = await cli(["decide", path]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(expectedDecision);
  });

  it("recorded Ask without charter replays its recorded decision", async () => {
    const ask = {
      id: "ask_1",
      messageId: "msg_1",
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
      estimate: null,
      decision: expectedDecision,
      status: "quoted",
      drafts: [],
    };
    const result = await cli(["decide", writeJson("ask-only.json", ask)]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(expectedDecision);
  });

  it("Ask+charter replays the recorded P2 goodwill decision, not a lossy recompute", async () => {
    // Two model-basis items of 0.3h: recorded total 0.6h is within the 0.75h
    // cap. Deriving hoursGuess from the total would price 0.6h per item
    // (1.2h) and flip the recompute to P3.
    const ask = {
      id: "ask_1",
      messageId: "msg_1",
      text: "extra work",
      kind: "deliverable",
      class: "goodwill-eligible",
      votes: ["quote", "quote", "quote"],
      confidence: 1,
      manipulation: { suspected: false, reason: null, targets: [] },
      clauses: [
        { id: "X1", quote: "blog content and ongoing posts are not included", verified: true },
      ],
      grounded: true,
      estimate: {
        items: [
          { name: "Thing A", hours: 0.3, price: 18, basis: "model" },
          { name: "Thing B", hours: 0.3, price: 18, basis: "model" },
        ],
        hours: 0.6,
        price: 36,
        basis: "model",
      },
      decision: { rule: "P2", action: "goodwill", by: "policy" },
      status: "given",
      drafts: [],
    };
    const result = await cli([
      "decide",
      writeJson("ask-p2.json", { ...ask, charter: baseCharter }),
    ]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ rule: "P2", action: "goodwill", by: "policy" });
  });

  it("Ask+charter replays the recorded P3 quote when the goodwill budget was spent", async () => {
    // The 0.5h rate-card item is within cap, but the recorded decision was
    // made with the budget exhausted; recomputing with 0 given flips to P2.
    const ask = {
      id: "ask_1",
      messageId: "msg_1",
      text: "extra work",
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
        items: [{ name: "Contact-detail change", hours: 0.5, price: 30, basis: "rate_card" }],
        hours: 0.5,
        price: 30,
        basis: "rate_card",
      },
      decision: { rule: "P3", action: "quote", by: "policy" },
      status: "quoted",
      drafts: [],
    };
    const result = await cli([
      "decide",
      writeJson("ask-p3.json", { ...ask, charter: baseCharter }),
    ]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(expectedDecision);
  });

  it("Ask without a recorded decision recomputes with per-item model hours, never P2 on a guess", async () => {
    const ask = {
      id: "ask_1",
      messageId: "msg_1",
      text: "extra work",
      kind: "deliverable",
      class: "goodwill-eligible",
      votes: ["quote", "quote", "quote"],
      confidence: 1,
      manipulation: { suspected: false, reason: null, targets: [] },
      clauses: [
        { id: "X1", quote: "blog content and ongoing posts are not included", verified: true },
      ],
      grounded: true,
      estimate: {
        items: [
          { name: "Thing A", hours: 0.3, price: 18, basis: "model" },
          { name: "Thing B", hours: 0.3, price: 18, basis: "model" },
        ],
        hours: 0.6,
        price: 36,
        basis: "model",
      },
      decision: null,
      status: "given",
      drafts: [],
    };
    const result = await cli([
      "decide",
      writeJson("ask-nodecision.json", { ...ask, charter: baseCharter }),
    ]);
    expect(result.code).toBe(0);
    // Model-basis items are a guess: recompute can never be P2, however small.
    expect(JSON.parse(result.stdout)).toEqual(expectedDecision);
  });

  it("exhausted goodwill budget flips the small ask to P3 in every shape; zero given is P2", async () => {
    for (const [name, value] of [
      ["flat-exhausted.json", { ...smallDecideInput, charter: baseCharter, goodwillHoursGiven: 2 }],
      [
        "flat-nested-exhausted.json",
        { ...smallDecideInput, charter: baseCharter, goodwill: { hoursGiven: 2 } },
      ],
      [
        "canon-input-exhausted.json",
        { input: { ...smallDecideInput, goodwillHoursGiven: 2 }, charter: baseCharter },
      ],
      // LedgerSchema's field name (src/core/schemas.ts), flat and canonical.
      [
        "flat-ledger-exhausted.json",
        {
          ...smallDecideInput,
          charter: baseCharter,
          ledger: { goodwillHoursGiven: 2 },
        },
      ],
      [
        "canon-input-ledger-exhausted.json",
        {
          input: { ...smallDecideInput, ledger: { goodwillHoursGiven: 2 } },
          charter: baseCharter,
        },
      ],
    ] as const) {
      const result = await cli(["decide", writeJson(name, value)]);
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(expectedDecision);
    }
    const zero = await cli([
      "decide",
      writeJson("flat-zero.json", {
        ...smallDecideInput,
        charter: baseCharter,
        goodwillHoursGiven: 0,
      }),
    ]);
    expect(zero.code).toBe(0);
    expect(JSON.parse(zero.stdout)).toEqual({ rule: "P2", action: "goodwill", by: "policy" });
  });

  it("negative or non-numeric goodwill in any present source exits 2, never P2", async () => {
    const infPath = join(dir, "inf-goodwill.json");
    const infText = JSON.stringify({ ...smallDecideInput, charter: baseCharter });
    // 1e999 parses to Infinity in JS JSON.parse; the finite check must catch it.
    writeFileSync(infPath, `${infText.slice(0, -1)},"goodwillHoursGiven":1e999}`);
    const minimalAsk = {
      id: "ask_1",
      messageId: "msg_1",
      class: "quote",
      votes: ["quote", "quote", "quote"],
      decision: expectedDecision,
    };
    for (const path of [
      // Negative nested goodwill object (flat and canonical shapes).
      writeJson("flat-neg-nested.json", {
        ...smallDecideInput,
        charter: baseCharter,
        goodwill: { hoursGiven: -5 },
      }),
      writeJson("canon-neg-nested.json", {
        input: smallDecideInput,
        charter: baseCharter,
        goodwill: { hoursGiven: -5 },
      }),
      // Negative goodwillHoursGiven inside the canonical input.
      writeJson("canon-input-neg.json", {
        input: { ...smallDecideInput, goodwillHoursGiven: -5 },
        charter: baseCharter,
      }),
      // Present-but-invalid direct values are rejected, not coerced to 0.
      writeJson("flat-direct-neg.json", {
        ...smallDecideInput,
        charter: baseCharter,
        goodwillHoursGiven: -5,
      }),
      writeJson("flat-direct-string.json", {
        ...smallDecideInput,
        charter: baseCharter,
        goodwillHoursGiven: "2",
      }),
      writeJson("flat-nested-string.json", {
        ...smallDecideInput,
        charter: baseCharter,
        goodwill: { hoursGiven: "2" },
      }),
      // Present-but-invalid ledger goodwill is rejected the same way.
      writeJson("flat-ledger-neg.json", {
        ...smallDecideInput,
        charter: baseCharter,
        ledger: { goodwillHoursGiven: -5 },
      }),
      writeJson("canon-input-ledger-string.json", {
        input: { ...smallDecideInput, ledger: { goodwillHoursGiven: "2" } },
        charter: baseCharter,
      }),
      writeJson("ask-neg-goodwill.json", {
        ...minimalAsk,
        charter: baseCharter,
        goodwillHoursGiven: -5,
      }),
      infPath,
    ]) {
      const result = await cli(["decide", path]);
      expect(result.code).toBe(2);
      expect(result.stdout).toBe("");
      expect(JSON.parse(result.stderr).error.code).toBe("invalid_input");
    }
  });

  it("malformed JSON, missing charter and bad winningClass exit 2 invalid_input", async () => {
    const badJson = join(dir, "bad.json");
    writeFileSync(badJson, "{not json");
    for (const path of [
      badJson,
      writeJson("nocharter.json", { input: decideInput }),
      writeJson("badclass.json", { ...decideInput, winningClass: "bogus", charter: baseCharter }),
    ]) {
      const result = await cli(["decide", path]);
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stderr).error.code).toBe("invalid_input");
      expect(result.stdout).toBe("");
    }
  });
});

describe("proviso usage errors", () => {
  it("no args, unknown command, missing --message, unreadable file each exit 2", async () => {
    for (const argv of [
      [],
      ["frobnicate"],
      ["classify", "--charter", northsidePath],
      ["classify", "--charter", northsidePath, "--message"],
      ["classify", "--message", "--charter", northsidePath],
      ["decide", join(dir, "does-not-exist.json")],
      ["classify", "--charter", join(dir, "nope.json"), "--message", "hi"],
    ]) {
      const result = await cli(argv);
      expect(result.code).toBe(2);
      expect(result.stdout).toBe("");
      expect(JSON.parse(result.stderr).error).toBeTruthy();
    }
  });

  it("--help prints usage JSON to stdout exit 0", async () => {
    const result = await cli(["--help"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).usage).toContain("proviso charter");
  });
});

describe("proviso spawn smoke", () => {
  it("tsx src/cli.ts decide prints the Decision and exits 0", () => {
    const path = writeJson("spawn.json", { input: decideInput, charter: baseCharter });
    const out = execFileSync(
      join(process.cwd(), "node_modules/.bin/tsx"),
      ["src/cli.ts", "decide", path],
      { cwd: process.cwd(), encoding: "utf8", env: { ...process.env, OPENROUTER_API_KEY: "" } },
    );
    expect(JSON.parse(out)).toEqual(expectedDecision);
  });

  it("runs through a bin symlink, as npx proviso does", () => {
    const path = writeJson("spawn-link.json", { input: decideInput, charter: baseCharter });
    const link = join(dir, "proviso-bin");
    symlinkSync(join(process.cwd(), "src/cli.ts"), link);
    const binDir = join(process.cwd(), "node_modules/.bin");
    const out = execFileSync(link, ["decide", path], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: { ...process.env, OPENROUTER_API_KEY: "", PATH: `${binDir}:${process.env.PATH ?? ""}` },
    });
    expect(JSON.parse(out)).toEqual(expectedDecision);
  });
});
