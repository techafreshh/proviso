import lastRun from "../eval/last_run.json" with { type: "json" };
import { createApp } from "./http/app.ts";
import type { ModelClient } from "./llm/client.ts";
import { FakeModelClient } from "./llm/fake.ts";
import { createModelClient, LlmConfigError } from "./llm/live.ts";
import { type D1DatabaseLike, D1Store } from "./store/d1.ts";
import { MemoryStore } from "./store/memory.ts";

export interface Env {
  // Typed unknown so this entry imports cleanly under the Node typecheck;
  // the cast below handles the D1 binding shape.
  DB?: unknown;
  OPENROUTER_API_KEY?: string;
  PROVISO_LLM?: string;
  PROVISO_MODEL?: string;
  PROVISO_RPM?: string;
  LLM_TIMEOUT_MS?: string;
}

// One cached client per isolate, keyed by a fingerprint of the
// backend-relevant env: LiveModelClient's RPM limiter is per-instance, so
// rebuilding per request would reset pacing and defeat PROVISO_RPM. The
// fingerprint (including the key) stays in memory and is never logged.
let cachedClient: { fingerprint: string; client: ModelClient } | null = null;

function modelFromEnv(env: Env): ModelClient {
  const record: Record<string, string | undefined> = {
    OPENROUTER_API_KEY: env.OPENROUTER_API_KEY,
    PROVISO_LLM: env.PROVISO_LLM,
    PROVISO_MODEL: env.PROVISO_MODEL,
    PROVISO_RPM: env.PROVISO_RPM,
    LLM_TIMEOUT_MS: env.LLM_TIMEOUT_MS,
  };
  const fingerprint = JSON.stringify(record);
  if (cachedClient?.fingerprint === fingerprint) {
    return cachedClient.client;
  }
  let client: ModelClient;
  try {
    client = createModelClient(record);
  } catch (err) {
    if (err instanceof LlmConfigError) {
      console.warn(`${err.message} Falling back to the scripted (fake) backend.`);
      client = new FakeModelClient();
    } else {
      throw err;
    }
  }
  cachedClient = { fingerprint, client };
  return client;
}

// One fallback store per isolate: a fresh MemoryStore per request would
// lose every session between requests when no D1 binding is present.
const fallbackStore = new MemoryStore();

// The committed held-out run travels with the Worker bundle, so the
// Accuracy panel recomputes from it on the public URL and in
// `npm run dev` exactly as the Node entry does from disk.
const lastRunText = JSON.stringify(lastRun);

export default {
  async fetch(request: Request, env?: Env) {
    const store = env?.DB ? new D1Store(env.DB as unknown as D1DatabaseLike) : fallbackStore;
    const bindings = env ?? {};
    return createApp({
      store,
      model: modelFromEnv(bindings),
      // The committed held-out run is bundled in, so /api/accuracy has a
      // number on the public URL without a filesystem; metrics recompute
      // as in Node.
      loadLastRun: async () => lastRunText,
    }).fetch(request, bindings);
  },
};
