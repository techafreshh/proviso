import { describe, expect, it } from "vitest";
import { ApiErrorBody } from "../src/http/errors.ts";
import { handler, parsePort } from "../src/server.ts";

const base = "http://localhost";

describe("node entrypoint handler", () => {
  it("GET /api returns 404 in the §10 error shape, not the SPA shell", async () => {
    const res = await handler(new Request(`${base}/api`));
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    const parsed = ApiErrorBody.parse(await res.json());
    expect(parsed.error.code).toBe("not_found");
  });

  it("GET /api/nope returns 404 in the §10 error shape", async () => {
    const res = await handler(new Request(`${base}/api/nope`));
    expect(res.status).toBe(404);
    const parsed = ApiErrorBody.parse(await res.json());
    expect(parsed.error.code).toBe("not_found");
  });

  it("GET /healthz/ matches the bare app (404 shape), not the SPA shell", async () => {
    const res = await handler(new Request(`${base}/healthz/`));
    expect(res.status).toBe(404);
    const parsed = ApiErrorBody.parse(await res.json());
    expect(parsed.error.code).toBe("not_found");
  });

  it('GET /healthz returns {"ok":true}', async () => {
    const res = await handler(new Request(`${base}/healthz`));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
  });

  it("malformed JSON POST to bare /api returns 400 invalid_json, never 500", async () => {
    const res = await handler(
      new Request(`${base}/api`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{bad json",
      }),
    );
    expect(res.status).toBe(400);
    expect(res.status).not.toBe(500);
    const parsed = ApiErrorBody.parse(await res.json());
    expect(parsed.error.code).toBe("invalid_json");
  });

  it("GET / returns 200 HTML with the root mount", async () => {
    const res = await handler(new Request(`${base}/`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    await expect(res.text()).resolves.toContain('id="root"');
  });

  it("GET an SPA route returns 200 HTML", async () => {
    const res = await handler(new Request(`${base}/some/spa/route`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
  });
});

describe("parsePort", () => {
  it("defaults to 8787 when unset or unparseable", () => {
    expect(parsePort(undefined)).toBe(8787);
    expect(parsePort("")).toBe(8787);
    expect(parsePort("abc")).toBe(8787);
    expect(parsePort("0")).toBe(8787);
  });

  it("honours a valid PORT", () => {
    expect(parsePort("9999")).toBe(9999);
  });
});
