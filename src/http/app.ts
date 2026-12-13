import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { MiddlewareHandler } from "hono/types";
import { CONFIG, type Config } from "../core/config.ts";
import type { Charter } from "../core/schemas.ts";
import type { ModelClient } from "../llm/client.ts";
import { FakeFixtureNotFoundError, FakeModelClient } from "../llm/fake.ts";
import { LlmConfigError, LlmError } from "../llm/live.ts";
import { MemoryStore } from "../store/memory.ts";
import { NORTHSIDE_SEED } from "../store/seed.ts";
import type { Store } from "../store/store.ts";
import { apiError } from "./errors.ts";
import { registerApiRoutes } from "./routes.ts";

// Malformed JSON must never surface as a 500 (AGENTS.md rule 8). The body is
// parsed from a clone so the original request stays unconsumed for handlers.
const rejectMalformedJson: MiddlewareHandler = async (c, next) => {
  const method = c.req.method;
  const path = c.req.path;
  const isBodyMethod = method === "POST" || method === "PATCH" || method === "PUT";
  const contentType = (c.req.header("content-type") ?? "").toLowerCase();
  const isApiPath = path === "/api" || path.startsWith("/api/");
  if (isBodyMethod && isApiPath && contentType.includes("application/json")) {
    const text = await c.req.raw.clone().text();
    if (text.trim() !== "") {
      try {
        JSON.parse(text);
      } catch {
        return apiError(c, 400, "invalid_json", "Request body is not valid JSON.");
      }
    }
  }
  await next();
};

export interface CreateAppDeps {
  store?: Store;
  seed?: Charter;
  now?: () => Date;
  newId?: () => string;
  model?: ModelClient;
  config?: Config;
  // Reads eval/last_run.json fresh on each accuracy request (Node entry:
  // from disk; Worker: the bundled copy); without it accuracy answers 503.
  loadLastRun?: () => Promise<string | null>;
}

export function createApp(deps: CreateAppDeps = {}) {
  const store = deps.store ?? new MemoryStore();
  const seed = deps.seed ?? NORTHSIDE_SEED;
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const model = deps.model ?? new FakeModelClient();
  const config = deps.config ?? CONFIG;

  const app = new Hono();

  app.use("*", rejectMalformedJson);

  app.get("/healthz", (c) => c.json({ ok: true }));

  registerApiRoutes(app, { store, seed, now, newId, model, config, loadLastRun: deps.loadLastRun });

  app.notFound((c) => apiError(c, 404, "not_found", "The requested path was not found."));

  app.onError((err, c) => {
    // Defence in depth: model failures that escape the service layer map to
    // the same plain 502 the Inbox already shows, never an unhandled 500.
    if (
      err instanceof LlmConfigError ||
      err instanceof LlmError ||
      err instanceof FakeFixtureNotFoundError
    ) {
      return apiError(
        c,
        502,
        "model_unavailable",
        "The model is unavailable right now. Please try again.",
      );
    }
    if (err instanceof HTTPException) {
      const code = err.status === 400 ? "invalid_json" : "bad_request";
      return apiError(c, err.status, code, err.message || "The request could not be processed.");
    }
    return apiError(c, 500, "internal_error", "Something went wrong. Please try again.");
  });

  return app;
}

export default createApp();
