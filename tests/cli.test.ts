import { execFileSync } from "node:child_process";
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli.ts";
import type { Charter } from "../src/core/schemas.ts";
import { CharterSchema } from "../src/core/schemas.ts";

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

const expectedDecision = { rule: "P3", action: "quote", by: "policy" };

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
  fetchCalls: number;
}

async function cli(
  argv: string[],
  env: Record<string, string | undefined> = {},
): Promise<CliResult> {
  let stdout = "";
  let stderr = "";
  let fetchCalls = 0;
  const code = await runCli(argv, {
    env,
    fetchFn: async () => {
      fetchCalls += 1;
      throw new Error("network must not be used");
    },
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
