// Anonymous session cookie (PRD §9): HttpOnly, SameSite=Lax, 7-day expiry
// from creation on the real clock. Hand-rolled for exact header control and
// pure unit tests without a Hono context.

export const SESSION_COOKIE_NAME = "proviso_session";
export const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
export const SESSION_TTL_SECONDS = 604800;

export function buildSessionCookie(id: string, secure = false): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(id)}`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function parseSessionCookie(header: string | null | undefined): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(`${SESSION_COOKIE_NAME}=`)) continue;
    const value = trimmed.slice(SESSION_COOKIE_NAME.length + 1).trim();
    if (value === "") return null;
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

export function isFreshSession(createdAt: string, now: Date): boolean {
  const created = Date.parse(createdAt);
  if (Number.isNaN(created)) return false;
  return now.getTime() - created <= SESSION_TTL_MS;
}
