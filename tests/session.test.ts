import { describe, expect, it } from "vitest";
import type { Charter } from "../src/core/schemas.ts";
import { createApp } from "../src/http/app.ts";
import {
  buildSessionCookie,
  parseSessionCookie,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
} from "../src/http/cookies.ts";
import { ApiErrorBody } from "../src/http/errors.ts";
import { MemoryStore } from "../src/store/memory.ts";
import { NORTHSIDE_SEED } from "../src/store/seed.ts";

const T0 = Date.parse("2026-01-13T09:12:00Z");

interface SessionStateBody {
  session: { id: string; simNow: string; messagesLeft: number };
  charter: Charter;
  thread: { messages: unknown[] };
  asks: unknown[];
  ledger: {
    agreed: number;
    quotedNotAgreed: number;
    goodwillHoursGiven: number;
    goodwillHoursPerMonth: number;
  };
  config: { k: number; lowConfidence: number; highConfidence: number; followupAfterHours: number };
}

async function jsonBody(res: Response): Promise<SessionStateBody> {
  return (await res.json()) as SessionStateBody;
}

function makeApp() {
  let nowMs = T0;
  let counter = 0;
  const store = new MemoryStore();
  const app = createApp({
    store,
    now: () => new Date(nowMs),
    newId: () => `session-${++counter}`,
  });
  return {
    app,
    store,
    advance: (ms: number) => {
      nowMs += ms;
    },
    nowIso: () => new Date(nowMs).toISOString(),
  };
}

function cookieFrom(res: Response): string {
  const setCookie = res.headers.get("set-cookie") ?? "";
  const pair = setCookie.split(";")[0] ?? "";
  return pair;
}

async function postSession(
  app: ReturnType<typeof createApp>,
  options: { cookie?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  const init: RequestInit = { method: "POST", headers };
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  return app.request("/api/session", init);
}

describe("session cookie helpers", () => {
  it("build/parse round-trip carries the session id and required attributes", () => {
    const header = buildSessionCookie("abc-123");
    expect(header).toContain(`${SESSION_COOKIE_NAME}=abc-123`);
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).toContain("Max-Age=604800");
    expect(header).toContain("Path=/");
    expect(parseSessionCookie(header)).toBe("abc-123");
    expect(SESSION_TTL_MS).toBe(7 * 24 * 3600 * 1000);
  });

  it("parse finds our cookie among others and returns null for garbage", () => {
    expect(parseSessionCookie("other=1; proviso_session=xyz; theme=dark")).toBe("xyz");
    expect(parseSessionCookie("other=1")).toBeNull();
    expect(parseSessionCookie("")).toBeNull();
    expect(parseSessionCookie(null)).toBeNull();
    expect(parseSessionCookie(undefined)).toBeNull();
    expect(parseSessionCookie("proviso_session=")).toBeNull();
  });

  it("Secure is only added when requested (https)", () => {
    expect(buildSessionCookie("abc")).not.toContain("Secure");
    expect(buildSessionCookie("abc", true)).toContain("Secure");
  });
});

describe("POST /api/session", () => {
  it("first POST sets an HttpOnly SameSite=Lax cookie and returns the seeded northside state", async () => {
    const { app } = makeApp();
    const res = await postSession(app);
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Max-Age=604800");
    expect(setCookie).toContain("Path=/");

    const body = await jsonBody(res);
    expect(body.session.id).toBe("session-1");
    expect(body.session.simNow).toBe(new Date(T0).toISOString());
    expect(body.session.messagesLeft).toBe(40);
    expect(body.charter.id).toBe("northside");
    expect(body.charter.goodwill.hoursPerMonth).toBe(2);
    expect(body.charter.rateCard.hourlyRate).toBe(60);
    expect(body.thread.messages).toEqual([]);
    expect(body.asks).toEqual([]);
    expect(body.ledger).toEqual({
      agreed: 0,
      quotedNotAgreed: 0,
      goodwillHoursGiven: 0,
      goodwillHoursPerMonth: 2,
    });
    expect(body.config).toEqual({
      k: 3,
      lowConfidence: 0.55,
      highConfidence: 0.8,
      followupAfterHours: 72,
    });
  });

  it("second POST with the cookie returns the same session unchanged", async () => {
    const { app, advance } = makeApp();
    const first = await postSession(app);
    const cookie = cookieFrom(first);
    const firstBody = await jsonBody(first);

    advance(60 * 60 * 1000);
    const second = await postSession(app, { cookie });
    expect(second.status).toBe(200);
    const secondBody = await jsonBody(second);
    expect(secondBody.session.id).toBe(firstBody.session.id);
    expect(secondBody.session.simNow).toBe(firstBody.session.simNow);
  });

  it('POST with {"reset": true} restores seeded state in place (same id)', async () => {
    const { app, store, advance, nowIso } = makeApp();
    const first = await postSession(app);
    const cookie = cookieFrom(first);
    const sessionId = ((await jsonBody(first)) as { session: { id: string } }).session.id;

    await store.appendMessage({
      id: "msg-1",
      sessionId,
      role: "client",
      text: "hello",
      simAt: new Date(T0).toISOString(),
    });
    await store.tryDebitGoodwill({
      id: "gw-1",
      sessionId,
      askId: null,
      hours: 0.5,
      at: new Date(T0).toISOString(),
    });

    advance(24 * 3600 * 1000);
    const res = await postSession(app, { cookie, body: { reset: true } });
    expect(res.status).toBe(200);
    const body = await jsonBody(res);
    expect(body.session.id).toBe(sessionId);
    expect(body.session.simNow).toBe(nowIso());
    expect(body.thread.messages).toEqual([]);
    expect(body.ledger.goodwillHoursGiven).toBe(0);
    expect(body.ledger.goodwillHoursPerMonth).toBe(2);
    expect(body.charter).toEqual(NORTHSIDE_SEED);
  });

  it("POST with an unknown cookie creates a new session", async () => {
    const { app } = makeApp();
    const res = await postSession(app, { cookie: "proviso_session=does-not-exist" });
    expect(res.status).toBe(200);
    const body = await jsonBody(res);
    expect(body.session.id).toBe("session-1");
    expect(res.headers.get("set-cookie") ?? "").toContain("HttpOnly");
  });

  it("POST with an expired (>7 days) cookie creates a new session", async () => {
    const { app, advance } = makeApp();
    const first = await postSession(app);
    const cookie = cookieFrom(first);
    const firstBody = await jsonBody(first);

    advance(8 * 24 * 3600 * 1000);
    const res = await postSession(app, { cookie });
    expect(res.status).toBe(200);
    const body = await jsonBody(res);
    expect(body.session.id).not.toBe(firstBody.session.id);
    expect(body.session.simNow).toBe(new Date(T0 + 8 * 24 * 3600 * 1000).toISOString());
  });

  it("browser-supplied decision/balance fields are ignored", async () => {
    const { app } = makeApp();
    const res = await postSession(app, {
      body: { reset: false, agreed: 9999, goodwillHoursGiven: 9999, decision: "quote" },
    });
    expect(res.status).toBe(200);
    const body = await jsonBody(res);
    expect(body.ledger.agreed).toBe(0);
    expect(body.ledger.goodwillHoursGiven).toBe(0);
  });
});

describe("GET /api/session", () => {
  it("returns 200 state with a fresh cookie", async () => {
    const { app } = makeApp();
    const first = await postSession(app);
    const cookie = cookieFrom(first);

    const res = await app.request("/api/session", { headers: { cookie } });
    expect(res.status).toBe(200);
    const body = await jsonBody(res);
    expect(body.charter.id).toBe("northside");
    expect(body.thread.messages).toEqual([]);
  });

  it("returns 404 in the error shape without a cookie", async () => {
    const { app } = makeApp();
    const res = await app.request("/api/session");
    expect(res.status).toBe(404);
    const parsed = ApiErrorBody.parse(await jsonBody(res));
    expect(parsed.error.code).toBe("session_not_found");
  });

  it("returns 404 for an expired cookie", async () => {
    const { app, advance } = makeApp();
    const first = await postSession(app);
    const cookie = cookieFrom(first);
    advance(8 * 24 * 3600 * 1000);

    const res = await app.request("/api/session", { headers: { cookie } });
    expect(res.status).toBe(404);
    const parsed = ApiErrorBody.parse(await jsonBody(res));
    expect(parsed.error.code).toBe("session_not_found");
  });
});
