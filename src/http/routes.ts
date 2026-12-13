import type { Context, Hono } from "hono";
import type { Config } from "../core/config.ts";
import type { Ask, Charter } from "../core/schemas.ts";
import type { ModelBackend, ModelClient } from "../llm/client.ts";
import { scoreLastRunText } from "../service/accuracy.ts";
import {
  advanceSessionClock,
  approveAsk,
  editAsk,
  giveAsk,
  negotiateAsk,
  OwnerActionError,
  type OwnerDeps,
  patchCharter,
  rejectAsk,
  resolveAsk,
} from "../service/owner-actions.ts";
import { UnderstandError, understandClientMessage } from "../service/understand.ts";
import type { SessionRecord, Store } from "../store/store.ts";
import { buildSessionCookie, isFreshSession, parseSessionCookie } from "./cookies.ts";
import { apiError } from "./errors.ts";

// Every §10 route over the service layer. Routes only resolve the session,
// read the raw body, map service errors to the §10 error shape and return
// the full state; all behaviour lives in src/service.

export interface ApiRouteDeps {
  store: Store;
  seed: Charter;
  now: () => Date;
  newId: () => string;
  model: ModelClient;
  config: Config;
  // Reads eval/last_run.json on each call (from disk in the Node entry,
  // from the Worker bundle); absent or unreadable means 503.
  loadLastRun?: () => Promise<string | null>;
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

export async function buildState(
  store: Store,
  session: SessionRecord,
  seed: Charter,
  config: Config,
  backend: ModelBackend,
) {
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
    backend,
    session: {
      id: session.id,
      simNow: session.simNow,
      messagesLeft: Math.max(0, config.maxMessagesPerSession - messages.length),
    },
    charter,
    thread: { messages },
    asks: asks.map((ask) => ({
      ...ask,
      changeOrderId: changeOrderIdByAskId.get(ask.id) ?? null,
    })),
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

type JsonBody = { ok: true; value: unknown } | { ok: false };

async function readJsonBody(c: Context): Promise<JsonBody> {
  const text = await c.req.raw.clone().text();
  if (text.trim() === "") {
    return { ok: true, value: undefined };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

function fieldOf(body: unknown, key: string): unknown {
  if (body !== null && typeof body === "object" && !Array.isArray(body)) {
    return (body as Record<string, unknown>)[key];
  }
  return undefined;
}

export function registerApiRoutes(app: Hono, deps: ApiRouteDeps): void {
  const { store, seed, now, newId, model, config } = deps;
  const ownerDeps: OwnerDeps = { store, model, config, now, newId, seed };

  async function resolveLiveSession(c: Context): Promise<SessionRecord | null> {
    const cookieId = parseSessionCookie(c.req.header("cookie"));
    const existing = cookieId ? await store.getSession(cookieId) : null;
    return existing && isFreshSession(existing.createdAt, now()) ? existing : null;
  }

  async function stateResponse(c: Context, session: SessionRecord) {
    const state = await buildState(store, session, seed, config, model.backend);
    c.header("Set-Cookie", buildSessionCookie(session.id, isSecureRequest(c)));
    return c.json(state);
  }

  function ownerError(c: Context, err: unknown) {
    if (err instanceof OwnerActionError) {
      return apiError(c, err.status, err.code, err.message);
    }
    throw err;
  }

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

    return stateResponse(c, session);
  });

  app.get("/api/session", async (c) => {
    const existing = await resolveLiveSession(c);
    if (!existing) {
      return apiError(c, 404, "session_not_found", "No session was found for this visit.");
    }
    return stateResponse(c, existing);
  });

  app.post("/api/session/messages", async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) {
      return apiError(c, 400, "invalid_json", "Request body is not valid JSON.");
    }
    const session = await resolveLiveSession(c);
    try {
      const result = await understandClientMessage(
        { store, model, config, now, newId, seed },
        { session, text: fieldOf(body.value, "text") },
      );
      return stateResponse(c, result.session);
    } catch (err) {
      if (err instanceof UnderstandError) {
        return apiError(c, err.status, err.code, err.message);
      }
      throw err;
    }
  });

  app.post("/api/session/advance", async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) {
      return apiError(c, 400, "invalid_json", "Request body is not valid JSON.");
    }
    const session = await resolveLiveSession(c);
    try {
      const result = await advanceSessionClock(ownerDeps, {
        session,
        days: fieldOf(body.value, "days"),
      });
      return stateResponse(c, result.session);
    } catch (err) {
      return ownerError(c, err);
    }
  });

  app.patch("/api/charter", async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) {
      return apiError(c, 400, "invalid_json", "Request body is not valid JSON.");
    }
    const session = await resolveLiveSession(c);
    try {
      const result = await patchCharter(ownerDeps, { session, body: body.value });
      return stateResponse(c, result.session);
    } catch (err) {
      return ownerError(c, err);
    }
  });

  app.get("/api/accuracy", async (c) => {
    let text: string | null = null;
    if (deps.loadLastRun) {
      try {
        text = await deps.loadLastRun();
      } catch {
        text = null;
      }
    }
    const payload = text === null ? null : scoreLastRunText(text);
    if (!payload) {
      return apiError(c, 503, "accuracy_unavailable", "Accuracy results are not available yet.");
    }
    return c.json(payload);
  });

  app.post("/api/asks/:id/approve", async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) {
      return apiError(c, 400, "invalid_json", "Request body is not valid JSON.");
    }
    const session = await resolveLiveSession(c);
    try {
      const result = await approveAsk(ownerDeps, { session, askId: c.req.param("id") ?? "" });
      return stateResponse(c, result.session);
    } catch (err) {
      return ownerError(c, err);
    }
  });

  app.post("/api/asks/:id/edit", async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) {
      return apiError(c, 400, "invalid_json", "Request body is not valid JSON.");
    }
    const session = await resolveLiveSession(c);
    try {
      const result = await editAsk(ownerDeps, {
        session,
        askId: c.req.param("id") ?? "",
        text: fieldOf(body.value, "text"),
      });
      return stateResponse(c, result.session);
    } catch (err) {
      return ownerError(c, err);
    }
  });

  app.post("/api/asks/:id/reject", async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) {
      return apiError(c, 400, "invalid_json", "Request body is not valid JSON.");
    }
    const session = await resolveLiveSession(c);
    try {
      const result = await rejectAsk(ownerDeps, { session, askId: c.req.param("id") ?? "" });
      return stateResponse(c, result.session);
    } catch (err) {
      return ownerError(c, err);
    }
  });

  app.post("/api/asks/:id/negotiate", async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) {
      return apiError(c, 400, "invalid_json", "Request body is not valid JSON.");
    }
    const session = await resolveLiveSession(c);
    try {
      const result = await negotiateAsk(ownerDeps, {
        session,
        askId: c.req.param("id") ?? "",
        option: fieldOf(body.value, "option"),
      });
      return stateResponse(c, result.session);
    } catch (err) {
      return ownerError(c, err);
    }
  });

  app.post("/api/asks/:id/resolve", async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) {
      return apiError(c, 400, "invalid_json", "Request body is not valid JSON.");
    }
    const session = await resolveLiveSession(c);
    try {
      const result = await resolveAsk(ownerDeps, {
        session,
        askId: c.req.param("id") ?? "",
        body: body.value,
      });
      return stateResponse(c, result.session);
    } catch (err) {
      return ownerError(c, err);
    }
  });

  app.post("/api/asks/:id/give", async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) {
      return apiError(c, 400, "invalid_json", "Request body is not valid JSON.");
    }
    const session = await resolveLiveSession(c);
    try {
      const result = await giveAsk(ownerDeps, { session, askId: c.req.param("id") ?? "" });
      return stateResponse(c, result.session);
    } catch (err) {
      return ownerError(c, err);
    }
  });
}
