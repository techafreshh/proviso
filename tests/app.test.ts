import { describe, expect, it } from "vitest";
import { createApp } from "../src/http/app.ts";
import { ApiErrorBody } from "../src/http/errors.ts";

const app = createApp();

describe("walking skeleton app", () => {
  it('GET /healthz returns {"ok":true}', async () => {
    const res = await app.request("/healthz");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
  });

  it("GET /api/nope returns 404 in the §10 error shape", async () => {
    const res = await app.request("/api/nope");
    expect(res.status).toBe(404);
    const body = await res.json();
    const parsed = ApiErrorBody.parse(body);
    expect(parsed.error.code).toBe("not_found");
    expect(parsed.error.message.length).toBeGreaterThan(0);
  });

  it("malformed JSON POST to /api/* returns 400, never 500", async () => {
    const res = await app.request("/api/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad json",
    });
    expect(res.status).toBe(400);
    expect(res.status).not.toBe(500);
    const parsed = ApiErrorBody.parse(await res.json());
    expect(parsed.error.code).toBe("invalid_json");
  });

  it("well-formed JSON POST to an unknown route returns 404 not_found", async () => {
    const res = await app.request("/api/nope", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(404);
    const parsed = ApiErrorBody.parse(await res.json());
    expect(parsed.error.code).toBe("not_found");
  });

  it("GET /nope against the bare app returns the error shape", async () => {
    const res = await app.request("/nope");
    expect(res.status).toBe(404);
    const parsed = ApiErrorBody.parse(await res.json());
    expect(parsed.error.code).toBe("not_found");
  });
});
