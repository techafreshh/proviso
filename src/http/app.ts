import type { Context } from "hono";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { MiddlewareHandler } from "hono/types";
import { CONFIG, type Config } from "../core/config.ts";
import type { Ask, Charter } from "../core/schemas.ts";
import type { ModelClient } from "../llm/client.ts";
import { FakeModelClient } from "../llm/fake.ts";
import { UnderstandError, understandClientMessage } from "../service/understand.ts";
import { MemoryStore } from "../store/memory.ts";
import { NORTHSIDE_SEED } from "../store/seed.ts";
import type { SessionRecord, Store } from "../store/store.ts";
import { buildSessionCookie, isFreshSession, parseSessionCookie } from "./cookies.ts";
import { apiError } from "./errors.ts";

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
}

// Statuses whose ask carries a change-order identity (`CO-<n>` in list order).
// Open asks only, matching OPEN_CHANGE_ORDER_STATUSES in
// src/service/understand.ts: closed change orders must not renumber the
// open ones a client reply can still reach.
const CHANGE_ORDER_STATUSES = new Set(["quoted", "approved", "edited", "sent", "negotiating"]);

const QUOTED_NOT_AGREED_STATUSES = new Set([
  "quoted",
  "approved",
  "edited",
  "sent",
  "negotiating",
  "declined",
  "lapsed",
]);

function isSecureRequest(c: Context): boolean {
  const forwarded = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwarded) return forwarded === "https";
  try {
    return new URL(c.req.url).protocol === "https:";
  } catch {
    return false;
  }
}

async function buildState(store: Store, session: SessionRecord, seed: Charter, config: Config) {
  const charter = (await store.getCharter(session.id)) ?? seed;
  const messages = await store.listMessages(session.id);
  const asks = await store.listAsks(session.id);
  const month = session.simNow.slice(0, 7);
  const goodwillHoursGiven = await store.goodwillGiven(session.id, month);

  let agreed = 0;
  let quotedNotAgreed = 0;
  for (const ask of asks as Ask[]) {
    const price = ask.estimate?.price ?? 0;
    if (ask.status === "accepted") {
      agreed += price;
    } else if (QUOTED_NOT_AGREED_STATUSES.has(ask.status)) {
      quotedNotAgreed += price;
    }
  }

  const changeOrderIdByAskId = new Map<string, string>();
  let changeOrderOrdinal = 0;
  for (const ask of asks as Ask[]) {
    if (CHANGE_ORDER_STATUSES.has(ask.status)) {
      changeOrderOrdinal += 1;
      changeOrderIdByAskId.set(ask.id, `CO-${changeOrderOrdinal}`);
    }
  }
  // Negotiation records are derived from the asks that carry a negotiating
  // client reply; the ask itself remains the stored record.
  const negotiations = (asks as Ask[])
    .filter((ask) => ask.clientReply?.intent === "negotiating")
    .map((ask) => ({
      id: ask.id,
      changeOrderId: changeOrderIdByAskId.get(ask.id) ?? ask.id,
      askId: ask.id,
      intent: "negotiating" as const,
      counter: ask.clientReply?.counter ?? null,
      messageId: ask.clientReply?.messageId ?? null,
      status: ask.status,
    }));

  return {
    session: {
      id: session.id,
      simNow: session.simNow,
      messagesLeft: Math.max(0, config.maxMessagesPerSession - messages.length),
    },
    charter,
    thread: { messages },
    asks,
    negotiations,
    ledger: {
      agreed,
      quotedNotAgreed,
      goodwillHoursGiven,
      goodwillHoursPerMonth: charter.goodwill.hoursPerMonth,
    },
    config: {
      k: config.k,
      lowConfidence: config.lowConfidence,
      highConfidence: config.highConfidence,
      followupAfterHours: config.followupAfterHours,
    },
  };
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

  app.post("/api/session", async (c) => {
    const text = await c.req.raw.clone().text();
    let reset = false;
    if (text.trim() !== "") {
      let body: unknown;
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        return apiError(c, 400, "invalid_json", "Request body is not valid JSON.");
      }
      // Only the reset flag is read. Decisions and balances are never taken
      // from the browser (PRD §9); they are derived on the server.
      if (
        body !== null &&
        typeof body === "object" &&
        !Array.isArray(body) &&
        (body as { reset?: unknown }).reset === true
      ) {
        reset = true;
      }
    }

    const nowDate = now();
    const nowIso = nowDate.toISOString();
    const cookieId = parseSessionCookie(c.req.header("cookie"));
    const existing = cookieId ? await store.getSession(cookieId) : null;

    let session: SessionRecord;
    if (existing && isFreshSession(existing.createdAt, nowDate)) {
      if (reset) {
        await store.resetSession(existing.id, seed, nowIso);
        session = (await store.getSession(existing.id)) ?? { ...existing, simNow: nowIso };
      } else {
        session = existing;
      }
    } else {
      const id = newId();
      session = await store.createSession({ id, seed, createdAt: nowIso, simNow: nowIso });
    }

    const state = await buildState(store, session, seed, config);
    c.header("Set-Cookie", buildSessionCookie(session.id, isSecureRequest(c)));
    return c.json(state);
  });

  app.get("/api/session", async (c) => {
    const nowDate = now();
    const cookieId = parseSessionCookie(c.req.header("cookie"));
    const existing = cookieId ? await store.getSession(cookieId) : null;
    if (!existing || !isFreshSession(existing.createdAt, nowDate)) {
      return apiError(c, 404, "session_not_found", "No session was found for this visit.");
    }
    const state = await buildState(store, existing, seed, config);
    c.header("Set-Cookie", buildSessionCookie(existing.id, isSecureRequest(c)));
    return c.json(state);
  });

  app.post("/api/session/messages", async (c) => {
    const rawBody = await c.req.raw.clone().text();
    let text: unknown;
    if (rawBody.trim() !== "") {
      let body: unknown;
      try {
        body = JSON.parse(rawBody) as unknown;
      } catch {
        return apiError(c, 400, "invalid_json", "Request body is not valid JSON.");
      }
      if (body !== null && typeof body === "object" && !Array.isArray(body)) {
        text = (body as { text?: unknown }).text;
      }
    }

    const cookieId = parseSessionCookie(c.req.header("cookie"));
    const existing = cookieId ? await store.getSession(cookieId) : null;
    const session = existing && isFreshSession(existing.createdAt, now()) ? existing : null;

    try {
      const result = await understandClientMessage(
        { store, model, config, now, newId, seed },
        { session, text },
      );
      const state = await buildState(store, result.session, seed, config);
      c.header("Set-Cookie", buildSessionCookie(result.session.id, isSecureRequest(c)));
      return c.json(state);
    } catch (err) {
      if (err instanceof UnderstandError) {
        return apiError(c, err.status, err.code, err.message);
      }
      throw err;
    }
  });

  app.notFound((c) => apiError(c, 404, "not_found", "The requested path was not found."));

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      const code = err.status === 400 ? "invalid_json" : "bad_request";
      return apiError(c, err.status, code, err.message || "The request could not be processed.");
    }
    return apiError(c, 500, "internal_error", "Something went wrong. Please try again.");
  });

  return app;
}

export default createApp();
