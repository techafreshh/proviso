import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FakeModelClient } from "../src/llm/fake.ts";
import {
  createModelClient,
  type FetchFn,
  LiveModelClient,
  LlmConfigError,
  LlmError,
  toStrictJsonSchema,
} from "../src/llm/live.ts";

const KEY = "sentinel-test-key-not-real";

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

interface RecordedCall {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
}

function jsonResponse(
  content: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(
    JSON.stringify({
      choices: [
        {
          message: {
            role: "assistant",
            content: typeof content === "string" ? content : JSON.stringify(content),
          },
        },
      ],
    }),
    { status, headers: { "content-type": "application/json", ...headers } },
  );
}

function scripted(responses: Array<Response | Error>) {
  const calls: RecordedCall[] = [];
  const queue = [...responses];
  const fetchFn: FetchFn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    const next = queue.shift();
    if (next === undefined) {
      throw new Error("no scripted response left");
    }
    if (next instanceof Error) {
      throw next;
    }
    return next;
  };
  return { calls, fetchFn };
}

function fakeClock(start = 0) {
  let now = start;
  const sleeps: number[] = [];
  return {
    now: () => now,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      now += ms;
    },
    sleeps,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function assertStrict(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) assertStrict(item);
    return;
  }
  if (value === null || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  if ("properties" in record) {
    expect(record.additionalProperties).toBe(false);
    expect(record.required).toEqual(Object.keys(record.properties as object));
  }
  for (const child of Object.values(record)) assertStrict(child);
}

const understandInput = {
  charterDigest: "digest",
  recentThread: [],
  message: "Can you also add a blog with 3 posts?",
};

describe("LiveModelClient request shape", () => {
  it("posts to OpenRouter with bearer auth, strict schema and require_parameters", async () => {
    const { calls, fetchFn } = scripted([jsonResponse(validUnderstand)]);
    const clock = fakeClock();
    const client = new LiveModelClient({
      apiKey: KEY,
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
    });
    const result = await client.understandMessage(understandInput);
    expect(result).toEqual(validUnderstand);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${KEY}`);
    const body = calls[0]?.body as {
      model: string;
      stream: boolean;
      temperature: number;
      provider: unknown;
      response_format: {
        type: string;
        json_schema: { name: string; strict: boolean; schema: unknown };
      };
    };
    expect(body.model).toBe("meta/muse-ember-1.1:free");
    expect(body.stream).toBe(false);
    expect(body.provider).toEqual({ require_parameters: true });
    expect(body.response_format.type).toBe("json_schema");
    expect(body.response_format.json_schema.name).toBe("understand_message");
    expect(body.response_format.json_schema.strict).toBe(true);
    assertStrict(body.response_format.json_schema.schema);
  });

  it("honours a model override and names each shape's schema", async () => {
    const extract = {
      project: "P",
      client: "C",
      currency: "USD",
      clauses: [],
      rate_card: { hourly_rate: 10, items: [] },
    };
    const { calls, fetchFn } = scripted([jsonResponse(extract)]);
    const clock = fakeClock();
    const client = new LiveModelClient({
      apiKey: KEY,
      model: "some/other:free",
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
    });
    await client.extractCharter({ proposalText: "anything" });
    const body = calls[0]?.body as {
      model: string;
      response_format: { json_schema: { name: string } };
    };
    expect(body.model).toBe("some/other:free");
    expect(body.response_format.json_schema.name).toBe("extract_charter");
  });

  it("draft names the draft schema and returns the parsed output", async () => {
    const validDraft = { subject: "Change order", body: "Hello", bullets: ["One"] };
    const { calls, fetchFn } = scripted([jsonResponse(validDraft)]);
    const clock = fakeClock();
    const client = new LiveModelClient({
      apiKey: KEY,
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
    });
    const result = await client.draft({
      draftType: "change_order",
      askText: "add a blog",
      verifiedLines: ["blog content and ongoing posts are not included"],
      styleNotes: "warm, short",
    });
    expect(result).toEqual(validDraft);
    expect(calls).toHaveLength(1);
    const body = calls[0]?.body as { response_format: { json_schema: { name: string } } };
    expect(body.response_format.json_schema.name).toBe("draft");
  });

  it("draft discards a schema-invalid sample and throws LlmError naming the draft shape", async () => {
    const { calls, fetchFn } = scripted([
      jsonResponse({ subject: "x" }),
      jsonResponse({ subject: "x" }),
    ]);
    const clock = fakeClock();
    const client = new LiveModelClient({
      apiKey: KEY,
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
    });
    const error = await client
      .draft({
        draftType: "change_order",
        askText: "add a blog",
        verifiedLines: [],
        styleNotes: "",
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LlmError);
    expect((error as Error).message).toContain("draft");
    expect(calls).toHaveLength(2);
  });

  it("rejects an over-long message before any HTTP call", async () => {
    const { calls, fetchFn } = scripted([]);
    const clock = fakeClock();
    const client = new LiveModelClient({
      apiKey: KEY,
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
    });
    await expect(
      client.understandMessage({ ...understandInput, message: "x".repeat(301) }),
    ).rejects.toThrow("message_too_long");
    expect(calls).toHaveLength(0);
  });
});

describe("LiveModelClient retry and failure path", () => {
  it("discards a schema-invalid sample, retries once, then succeeds", async () => {
    const { calls, fetchFn } = scripted([
      jsonResponse({ asks: "not-an-array" }),
      jsonResponse(validUnderstand),
    ]);
    const clock = fakeClock();
    const client = new LiveModelClient({
      apiKey: KEY,
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
    });
    await expect(client.understandMessage(understandInput)).resolves.toEqual(validUnderstand);
    expect(calls).toHaveLength(2);
  });

  it("throws LlmError after two invalid samples, leaking neither key nor body", async () => {
    const secretBody = "SECRET-BODY-MARKER";
    const { calls, fetchFn } = scripted([
      jsonResponse({ nope: secretBody }),
      jsonResponse({ nope: secretBody }),
    ]);
    const clock = fakeClock();
    const client = new LiveModelClient({
      apiKey: KEY,
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
    });
    const error = await client.understandMessage(understandInput).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LlmError);
    const message = (error as Error).message;
    expect(message).toContain("understand_message");
    expect(message).not.toContain(KEY);
    expect(message).not.toContain(secretBody);
    expect(calls).toHaveLength(2);
  });

  it("never prose-parses non-JSON content", async () => {
    const { calls, fetchFn } = scripted([
      jsonResponse("Here is your answer in prose, definitely not JSON."),
      jsonResponse("Still prose."),
    ]);
    const clock = fakeClock();
    const client = new LiveModelClient({
      apiKey: KEY,
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
    });
    await expect(client.understandMessage(understandInput)).rejects.toBeInstanceOf(LlmError);
    expect(calls).toHaveLength(2);
  });

  it("backs off on 429 using Retry-After, then succeeds", async () => {
    const { calls, fetchFn } = scripted([
      new Response(JSON.stringify({ error: "rate limited" }), {
        status: 429,
        headers: { "retry-after": "0" },
      }),
      jsonResponse(validUnderstand),
    ]);
    const clock = fakeClock();
    const client = new LiveModelClient({
      apiKey: KEY,
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
    });
    await expect(client.understandMessage(understandInput)).resolves.toEqual(validUnderstand);
    expect(calls).toHaveLength(2);
    expect(clock.sleeps).toContain(0);
  });

  it("retries a 500 and a network throw, then succeeds", async () => {
    const first = scripted([new Response("oops", { status: 500 }), jsonResponse(validUnderstand)]);
    const clockA = fakeClock();
    const clientA = new LiveModelClient({
      apiKey: KEY,
      fetchFn: first.fetchFn,
      now: clockA.now,
      sleep: clockA.sleep,
    });
    await expect(clientA.understandMessage(understandInput)).resolves.toEqual(validUnderstand);
    expect(first.calls).toHaveLength(2);

    const second = scripted([new Error("socket reset"), jsonResponse(validUnderstand)]);
    const clockB = fakeClock();
    const clientB = new LiveModelClient({
      apiKey: KEY,
      fetchFn: second.fetchFn,
      now: clockB.now,
      sleep: clockB.sleep,
    });
    await expect(clientB.understandMessage(understandInput)).resolves.toEqual(validUnderstand);
    expect(second.calls).toHaveLength(2);
  });

  it("bounds the body read by the timeout: a stalled body retries then throws", async () => {
    const calls: RecordedCall[] = [];
    const fetchFn: FetchFn = async (url, init) => {
      calls.push({ url, init, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      const signal = init.signal;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          // Headers arrive at once; the body never completes until aborted.
          signal?.addEventListener("abort", () => controller.error(new Error("aborted")));
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const clock = fakeClock();
    const client = new LiveModelClient({
      apiKey: KEY,
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
      timeoutMs: 5,
    });
    await expect(client.understandMessage(understandInput)).rejects.toBeInstanceOf(LlmError);
    expect(calls).toHaveLength(2);
  });

  it("caps the 429 Retry-After backoff at 30s", async () => {
    const { calls, fetchFn } = scripted([
      new Response(JSON.stringify({ error: "rate limited" }), {
        status: 429,
        headers: { "retry-after": "3600" },
      }),
      jsonResponse(validUnderstand),
    ]);
    const clock = fakeClock();
    const client = new LiveModelClient({
      apiKey: KEY,
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
    });
    await expect(client.understandMessage(understandInput)).resolves.toEqual(validUnderstand);
    expect(calls).toHaveLength(2);
    expect(clock.sleeps).toContain(30_000);
    expect(clock.sleeps).not.toContain(3_600_000);
  });

  it("times out per attempt via AbortController and throws after the retry", async () => {
    const calls: RecordedCall[] = [];
    const fetchFn: FetchFn = async (url, init) => {
      calls.push({ url, init, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    };
    const clock = fakeClock();
    const client = new LiveModelClient({
      apiKey: KEY,
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
      timeoutMs: 5,
    });
    await expect(client.understandMessage(understandInput)).rejects.toBeInstanceOf(LlmError);
    expect(calls).toHaveLength(2);
  });
});

describe("LiveModelClient rate limiting", () => {
  it("spaces request starts by at least 60000/rpm", async () => {
    const starts: number[] = [];
    const clock = fakeClock(1000);
    const fetchFn: FetchFn = async () => {
      starts.push(clock.now());
      return jsonResponse(validUnderstand);
    };
    const client = new LiveModelClient({
      apiKey: KEY,
      fetchFn,
      now: clock.now,
      sleep: clock.sleep,
      rpm: 20,
    });
    await client.understandMessage(understandInput);
    await client.understandMessage(understandInput);
    expect(starts).toHaveLength(2);
    expect((starts[1] ?? 0) - (starts[0] ?? 0)).toBeGreaterThanOrEqual(3000);
  });
});

describe("toStrictJsonSchema", () => {
  it("closes every object and requires all properties, stripping $schema", () => {
    const strict = toStrictJsonSchema({
      $schema: "x",
      type: "object",
      properties: { a: { type: "object", properties: { b: { type: "string" } } } },
    }) as Record<string, unknown>;
    expect(strict).not.toHaveProperty("$schema");
    expect(strict.additionalProperties).toBe(false);
    expect(strict.required).toEqual(["a"]);
    const inner = (strict.properties as Record<string, Record<string, unknown>>).a;
    expect(inner?.additionalProperties).toBe(false);
    expect(inner?.required).toEqual(["b"]);
  });
});

describe("createModelClient backend selection", () => {
  it("PROVISO_LLM=fake forces fake and makes zero outbound calls", async () => {
    let count = 0;
    const fetchFn: FetchFn = async () => {
      count += 1;
      throw new Error("must not be called");
    };
    const client = createModelClient({ PROVISO_LLM: "fake", OPENROUTER_API_KEY: KEY }, { fetchFn });
    expect(client).toBeInstanceOf(FakeModelClient);
    const raw = await client.understandMessage({
      ...understandInput,
      message: "Can you also add a blog with 3 posts?",
      sample: 0,
    });
    expect(raw).toBeTruthy();
    expect(count).toBe(0);
  });

  it("PROVISO_LLM=live without a key throws LlmConfigError", () => {
    expect(() => createModelClient({ PROVISO_LLM: "live" })).toThrow(LlmConfigError);
    expect(() => createModelClient({ PROVISO_LLM: "live", OPENROUTER_API_KEY: "  " })).toThrow(
      LlmConfigError,
    );
  });

  it("unset with a key selects live and reads PROVISO_MODEL", async () => {
    const { calls, fetchFn } = scripted([jsonResponse(validUnderstand)]);
    const clock = fakeClock();
    const client = createModelClient(
      { OPENROUTER_API_KEY: KEY, PROVISO_MODEL: "override/model:free" },
      { fetchFn, now: clock.now, sleep: clock.sleep },
    );
    expect(client).toBeInstanceOf(LiveModelClient);
    await client.understandMessage(understandInput);
    expect(((calls[0]?.body ?? {}) as { model: string }).model).toBe("override/model:free");
  });

  it("unset without a key selects fake", () => {
    expect(createModelClient({})).toBeInstanceOf(FakeModelClient);
  });

  it("reads PROVISO_RPM from env: spacing follows the env value, not the default", async () => {
    const starts: number[] = [];
    const clock = fakeClock(1000);
    const fetchFn: FetchFn = async () => {
      starts.push(clock.now());
      return jsonResponse(validUnderstand);
    };
    const client = createModelClient(
      { OPENROUTER_API_KEY: KEY, PROVISO_LLM: "live", PROVISO_RPM: "60" },
      { fetchFn, now: clock.now, sleep: clock.sleep },
    );
    await client.understandMessage(understandInput);
    await client.understandMessage(understandInput);
    expect(starts).toHaveLength(2);
    const spacing = (starts[1] ?? 0) - (starts[0] ?? 0);
    expect(spacing).toBeGreaterThanOrEqual(1000);
    expect(spacing).toBeLessThan(2000);
  });

  it("reads LLM_TIMEOUT_MS from env and applies it per attempt", async () => {
    const calls: RecordedCall[] = [];
    const fetchFn: FetchFn = async (url, init) => {
      calls.push({ url, init, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    };
    const clock = fakeClock();
    const client = createModelClient(
      { OPENROUTER_API_KEY: KEY, PROVISO_LLM: "live", LLM_TIMEOUT_MS: "5" },
      { fetchFn, now: clock.now, sleep: clock.sleep },
    );
    // With the 20s default this would hang past the test timeout instead.
    await expect(client.understandMessage(understandInput)).rejects.toBeInstanceOf(LlmError);
    expect(calls).toHaveLength(2);
  });

  it("an unknown PROVISO_LLM value throws LlmConfigError", () => {
    expect(() => createModelClient({ PROVISO_LLM: "bogus", OPENROUTER_API_KEY: KEY })).toThrow(
      LlmConfigError,
    );
  });

  it("no file under src/ui mentions the key env var", () => {
    const uiDir = join(process.cwd(), "src/ui");
    let checked = 0;
    for (const file of readdirSync(uiDir, { recursive: true })) {
      const full = join(uiDir, String(file));
      if (!statSync(full).isFile()) continue;
      checked += 1;
      const text = readFileSync(full, "utf8");
      expect(text, full).not.toContain("OPENROUTER_API_KEY");
    }
    expect(checked).toBeGreaterThan(0);
  });
});
