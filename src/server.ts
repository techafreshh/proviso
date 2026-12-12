import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createApp } from "./http/app.ts";

const app = createApp();

const rawPort = Number.parseInt(process.env.PORT ?? "", 10);
const port = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 8787;

const clientDir = resolve(fileURLToPath(new URL("../dist/client", import.meta.url)));

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

const FALLBACK_HTML =
  '<!doctype html><html lang="en"><head><meta charset="utf-8" />' +
  '<meta name="viewport" content="width=device-width, initial-scale=1.0" />' +
  '<title>Proviso</title></head><body><div id="root">Proviso</div></body></html>';

let warnedMissingBuild = false;

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function handleStatic(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  const candidate = resolve(join(clientDir, `.${pathname}`));
  if (candidate !== clientDir && !candidate.startsWith(clientDir + sep)) {
    return null;
  }
  if (candidate !== clientDir && (await isFile(candidate))) {
    const body = await readFile(candidate);
    const type = CONTENT_TYPES[extname(candidate).toLowerCase()] ?? "application/octet-stream";
    return new Response(request.method === "HEAD" ? null : body, {
      headers: { "content-type": type },
    });
  }
  const indexPath = join(clientDir, "index.html");
  if (await isFile(indexPath)) {
    const body = await readFile(indexPath);
    return new Response(request.method === "HEAD" ? null : body, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  if (!warnedMissingBuild) {
    warnedMissingBuild = true;
    console.warn("dist/client not found — run npm run build for the full client");
  }
  return new Response(request.method === "HEAD" ? null : FALLBACK_HTML, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

async function handler(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const isApiOrHealth = url.pathname === "/healthz" || url.pathname.startsWith("/api/");
  if (!isApiOrHealth && (request.method === "GET" || request.method === "HEAD")) {
    const staticResponse = await handleStatic(request);
    if (staticResponse) return staticResponse;
  }
  return app.fetch(request);
}

const server = serve({ fetch: handler, port, hostname: "0.0.0.0" }, (info) => {
  console.log(`Proviso listening on http://0.0.0.0:${info.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
