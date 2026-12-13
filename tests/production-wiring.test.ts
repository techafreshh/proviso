import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/http/app.ts";
import { ApiErrorBody } from "../src/http/errors.ts";
import { createModelClient } from "../src/llm/live.ts";
import { MemoryStore } from "../src/store/memory.ts";
import { scriptedBanner } from "../src/ui/panels.ts";
import worker from "../src/worker.ts";

const KEY = "test-key-not-a-real-key";

function cookieFrom(res: Response): string {
  return (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

describe("backend selection is reported in state", () => {
  it("no key in the environment selects fake", async () => {
    const app = createApp({ store: new MemoryStore(), model: createModelClient({}) });
    const res = await app.request("/api/session", { method: "POST" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { backend: string }).backend).toBe("fake");
  });

  it("PROVISO_LLM=fake wins even when a key is present", async () => {
    const app = createApp({
      store: new MemoryStore(),
      model: createModelClient({ PROVISO_LLM: "fake", OPENROUTER_API_KEY: KEY }),
    });
    const res = await app.request("/api/session", { method: "POST" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { backend: string }).backend).toBe("fake");
  });

  it("a present key selects live without any model call at session creation", async () => {
    let fetchCalls = 0;
    const model = createModelClient(
      { OPENROUTER_API_KEY: KEY },
      {
        fetchFn: async () => {
          fetchCalls += 1;
          throw new Error("the network must not be called in tests");
        },
      },
    );
    const app = createApp({ store: new MemoryStore(), model });
    const res = await app.request("/api/session", { method: "POST" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { backend: string }).backend).toBe("live");
    expect(fetchCalls).toBe(0);
  });
});

describe("node entry", () => {
  it("with no key in the environment the backend is fake", async () => {
    // The ambient environment may carry a key (some factory stages do), so
    // re-import the entry with a cleaned environment to prove selection.
    const savedKey = process.env.OPENROUTER_API_KEY;
    const savedSelection = process.env.PROVISO_LLM;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.PROVISO_LLM;
    try {
      vi.resetModules();
      const { handler } = await import("../src/server.ts");
      const res = await handler(new Request("http://localhost/api/session", { method: "POST" }));
      expect(res.status).toBe(200);
      expect(((await res.json()) as { backend: string }).backend).toBe("fake");
    } finally {
      if (savedKey !== undefined) process.env.OPENROUTER_API_KEY = savedKey;
      if (savedSelection !== undefined) process.env.PROVISO_LLM = savedSelection;
      vi.resetModules();
    }
  });
});

describe("worker entry", () => {
  it("reads OPENROUTER_API_KEY and PROVISO_LLM from its environment", async () => {
    const res = await worker.fetch(
      new Request("http://localhost/api/session", { method: "POST" }),
      {
        PROVISO_LLM: "fake",
        OPENROUTER_API_KEY: KEY,
      },
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { backend: string }).backend).toBe("fake");
  });

  it("serves the accuracy number from the bundled eval/last_run.json", async () => {
    const res = await worker.fetch(new Request("http://localhost/api/accuracy"), {});
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { n: number; model?: string };
    expect(payload.n).toBeGreaterThan(0);
    expect(payload.model).toBeTruthy();
  });
});

describe("unknown input on the fake backend", () => {
  it("answers a plain 502 in the §10 shape and persists nothing", async () => {
    const app = createApp({ store: new MemoryStore() });
    const created = await app.request("/api/session", { method: "POST" });
    expect(created.status).toBe(200);
    const cookie = cookieFrom(created);

    const res = await app.request("/api/session/messages", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ text: "Please add a moonshot rocket dashboard with lasers." }),
    });
    expect(res.status).toBe(502);
    expect(res.status).not.toBe(500);
    const parsed = ApiErrorBody.parse(await res.json());
    expect(parsed.error.code).toBe("model_unavailable");
    expect(parsed.error.message).toBe("The model is unavailable right now. Please try again.");

    const state = await app.request("/api/session", { headers: { cookie } });
    expect(state.status).toBe(200);
    const body = (await state.json()) as {
      thread: { messages: unknown[] };
      asks: unknown[];
    };
    expect(body.thread.messages).toEqual([]);
    expect(body.asks).toEqual([]);
  });
});

describe("scripted banner helper", () => {
  it("returns the exact required wording for fake and null for live", () => {
    expect(scriptedBanner("fake")).toBe(
      "Scripted demo. The live model is not connected, so answers come from recorded examples.",
    );
    expect(scriptedBanner("live")).toBeNull();
  });
});
