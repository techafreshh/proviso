import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SUGGESTED_CHIPS } from "../src/ui/thread.ts";

// Packaging contract: the README and submission draft carry every section a
// judge or form reviewer needs, with open numbers left as placeholders.
// Accuracy values are deliberately not asserted here — they are proven by
// tests/eval-set.test.ts against the committed run instead.

const readme = readFileSync(join(process.cwd(), "README.md"), "utf8");
const submission = readFileSync(join(process.cwd(), "docs/submission.md"), "utf8");

describe("README packaging", () => {
  it("documents running locally on fake with no key", () => {
    const lower = readme.toLowerCase();
    expect(lower).toContain("run locally");
    expect(readme).toContain("npm install && npm run dev");
    expect(readme).toContain("npm run dev");
    expect(readme).toContain("/healthz");
  });

  it("documents running the eval, offline score and live-only single run", () => {
    const lower = readme.toLowerCase();
    expect(lower).toContain("run the eval");
    expect(readme).toContain("npx proviso score eval/last_run.json");
    expect(readme).toContain("npx proviso eval --split heldout");
    expect(lower).toContain("never resumes");
  });

  it("shows the policy table rows with live thresholds", () => {
    for (const row of ["| P0 |", "| P5 |", "| P1 |", "| P1b |", "| P2 |", "| P3 |", "| P4 |"]) {
      expect(readme, row).toContain(row);
    }
    expect(readme).toContain("k = 3");
    expect(readme).toContain("0.55");
    expect(readme).toContain("0.80");
  });

  it("states out of scope, honest limits, technologies and code reuse", () => {
    const lower = readme.toLowerCase();
    expect(lower).toContain("out of scope");
    expect(readme).toContain("prepares a human decision; does not replace reading the contract");
    expect(lower).toContain("technologies used");
    expect(lower).toContain("code reuse");
    expect(readme).toContain("Cloudflare");
    expect(readme).toContain("no code from any other repo");
  });

  it("carries the screenshot placeholder and leaves open numbers as placeholders", () => {
    expect(readme).toContain("docs/screenshot.png");
    expect(readme).toContain("Screenshot placeholder");
    expect(readme).toContain("[TECHA'S CALL]");
    expect(readme).toContain("[SOURCE NEEDED]");
  });

  it("keeps the first-run disclosure beside the accuracy section", () => {
    expect(readme).toContain("78.26%");
    expect(readme.toLowerCase()).toContain("accuracy");
  });

  it("accuracy table matches the committed held-out run, derived from the files", () => {
    const lastRun = JSON.parse(
      readFileSync(join(process.cwd(), "eval", "last_run.json"), "utf8"),
    ) as {
      meta: { model: string; k: number; gate?: { mode?: string } };
      metrics: { n: number; class_accuracy: number };
    };
    const heldoutItems = readFileSync(join(process.cwd(), "eval", "set.jsonl"), "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as { split: string })
      .filter((item) => item.split === "heldout").length;
    expect(readme).toContain(lastRun.meta.model);
    expect(readme).toContain(lastRun.metrics.class_accuracy.toFixed(4));
    expect(readme).toContain(`${heldoutItems} items`);
    expect(readme).toContain(`${lastRun.metrics.n} asks`);
    expect(readme).toContain(lastRun.meta.gate?.mode ?? "three-way");
  });
});

describe("submission draft", () => {
  it("video script names all five suggested chips verbatim", () => {
    expect(SUGGESTED_CHIPS).toHaveLength(5);
    for (const chip of SUGGESTED_CHIPS) {
      expect(submission, chip).toContain(chip);
    }
  });

  it("deck outline has exactly 7 slide headings", () => {
    const slides = submission.match(/^## Slide \d+:/gm) ?? [];
    expect(slides).toHaveLength(7);
  });

  it("drafts form descriptions with track, categories and technologies", () => {
    expect(submission).toContain("Specialized AI Agents");
    expect(submission.toLowerCase()).toContain("short description");
    expect(submission.toLowerCase()).toContain("long description");
    expect(submission.toLowerCase()).toContain("technologies");
  });
});
