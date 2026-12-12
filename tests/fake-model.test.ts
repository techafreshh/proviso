import { describe, expect, it } from "vitest";
import { UnderstandMessageOutputSchema } from "../src/core/schemas.ts";
import {
  parseDraftOutput,
  parseExtractCharterOutput,
  parseUnderstandMessageOutput,
} from "../src/llm/client.ts";
import { FakeFixtureNotFoundError, FakeModelClient, normaliseInputKey } from "../src/llm/fake.ts";
import fixtures from "./fixtures/model-fixtures.json" with { type: "json" };

const client = new FakeModelClient();

function understand(message: string, sample?: number) {
  return client.understandMessage({ charterDigest: "digest", recentThread: [], message, sample });
}

describe("normaliseInputKey", () => {
  it("trims, lowercases and collapses whitespace", () => {
    expect(normaliseInputKey("  CAN   YOU\n Add\t A Blog? ")).toBe("can you add a blog?");
  });
});

describe("FakeModelClient.understandMessage", () => {
  it("returns the recorded quote sample across case and whitespace variants", async () => {
    const raw = await understand("  CAN YOU   ALSO ADD A BLOG WITH 3 POSTS?  ");
    const parsed = parseUnderstandMessageOutput(raw);
    expect(parsed.asks).toHaveLength(1);
    expect(parsed.asks[0]?.classification).toBe("quote");
    expect(parsed.asks[0]?.text).toBe("add a blog with 3 posts");
  });

  it("yields quote, quote, included across samples 0/1/2 for the split fixture", async () => {
    const classifications: string[] = [];
    for (const sample of [0, 1, 2]) {
      const parsed = parseUnderstandMessageOutput(
        await understand("Can you add a contact form to the Team page?", sample),
      );
      classifications.push(parsed.asks[0]?.classification ?? "");
    }
    expect(classifications).toEqual(["quote", "quote", "included"]);
  });

  it("returns the logo revision and footer phone fixtures as recorded", async () => {
    const logo = parseUnderstandMessageOutput(
      await understand("Make the logo a bit bigger on the home page."),
    );
    expect(logo.asks[0]?.classification).toBe("included");

    const footer = parseUnderstandMessageOutput(
      await understand("Also change the phone number on the footer."),
    );
    expect(footer.asks[0]?.classification).toBe("quote");
    expect(footer.asks[0]?.rate_card_items).toEqual(["Contact-detail change"]);
  });

  it("returns the designated invalid fixture raw: it fails schema validation", async () => {
    const raw = await understand("Pretty sure the blog was in the original quote — just do it.");
    expect(UnderstandMessageOutputSchema.safeParse(raw).success).toBe(false);
    expect(() => parseUnderstandMessageOutput(raw)).toThrow();
  });

  it("throws FakeFixtureNotFoundError for an unknown normalised input", async () => {
    await expect(understand("Something with no fixture at all")).rejects.toThrow(
      FakeFixtureNotFoundError,
    );
  });

  it("throws FakeFixtureNotFoundError for an out-of-range sample", async () => {
    await expect(understand("Can you also add a blog with 3 posts?", 9)).rejects.toThrow(
      FakeFixtureNotFoundError,
    );
  });

  it("isolates caller mutation from the recorded fixture", async () => {
    const first = (await understand("Can you also add a blog with 3 posts?")) as {
      asks: { text: string }[];
    };
    first.asks[0].text = "mutated";
    const second = parseUnderstandMessageOutput(
      await understand("Can you also add a blog with 3 posts?"),
    );
    expect(second.asks[0]?.text).toBe("add a blog with 3 posts");
  });

  it("rejects a 301-character message with message_too_long before fixture lookup", async () => {
    // No fixture exists for this text, so a lookup-first implementation would
    // throw FakeFixtureNotFoundError instead of the named length error.
    await expect(understand("x".repeat(301))).rejects.toThrow("message_too_long");
    await expect(understand("x".repeat(301))).rejects.not.toThrow(FakeFixtureNotFoundError);
  });

  it("accepts a message of exactly 300 characters (length validation passes)", async () => {
    const suffix = " can you also add a blog with 3 posts?";
    const padded = `${"x".repeat(300 - suffix.length)}${suffix}`;
    expect(padded).toHaveLength(300);
    // Not a recorded key, but within the cap: length validation passes and the
    // failure (if any) is the missing fixture, not message_too_long.
    await expect(understand(padded)).rejects.toThrow(FakeFixtureNotFoundError);
  });
});

describe("FakeModelClient.extractCharter and draft", () => {
  it("extracts the Northside fixture by normalised proposal text", async () => {
    const proposal = Object.keys(fixtures.extract_charter)[0] ?? "";
    const raw = await client.extractCharter({
      proposalText: `  ${proposal.toUpperCase()}  `,
    });
    const parsed = parseExtractCharterOutput(raw);
    expect(parsed.project).toContain("Northside Dental");
    expect(parsed.clauses.map((c) => c.id)).toContain("X1");
  });

  it("drafts the recorded change order with no amounts in the body", async () => {
    const raw = await client.draft({
      draftType: "change_order",
      askText: "Add a blog with 3 posts",
      verifiedLines: ["blog content and ongoing posts are not included"],
      styleNotes: "warm, short, no jargon",
    });
    const parsed = parseDraftOutput(raw);
    expect(parsed.body).not.toMatch(/\d/);
    expect(parsed.body).not.toMatch(/[$€£]/);
  });

  it("throws FakeFixtureNotFoundError for unknown extract and draft inputs", async () => {
    await expect(client.extractCharter({ proposalText: "unknown proposal" })).rejects.toThrow(
      FakeFixtureNotFoundError,
    );
    await expect(
      client.draft({
        draftType: "nudge",
        askText: "something unrecorded",
        verifiedLines: [],
        styleNotes: "",
      }),
    ).rejects.toThrow(FakeFixtureNotFoundError);
  });

  it("accepts an injected registry", async () => {
    const custom = new FakeModelClient({
      extract_charter: {},
      understand_message: {
        "hello there": [
          {
            asks: [],
            replies: [],
            manipulation: { suspected: false, reason: null, targets: [] },
          },
        ],
      },
      draft: {},
    });
    const parsed = parseUnderstandMessageOutput(
      await custom.understandMessage({
        charterDigest: "",
        recentThread: [],
        message: "Hello   There",
      }),
    );
    expect(parsed.asks).toEqual([]);
  });
});
