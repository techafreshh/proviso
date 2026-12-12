import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { MiddlewareHandler } from "hono/types";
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

export function createApp() {
  const app = new Hono();

  app.use("*", rejectMalformedJson);

  app.get("/healthz", (c) => c.json({ ok: true }));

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
