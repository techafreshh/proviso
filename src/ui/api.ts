import type { Ask, Charter, ClientReplyCounter, Ledger } from "../core/schemas.ts";
import type { ThreadMessage } from "../store/store.ts";

// Browser API client for the §10 session endpoints. Every success response
// is the full server state; the UI replaces its state wholesale with it and
// never derives a price, a decision, or a balance of its own. The browser
// never sends a decision, a price or a balance (PRD §9).

export interface NegotiationRecord {
  id: string;
  changeOrderId: string;
  askId: string;
  intent: "negotiating";
  counter: ClientReplyCounter | null;
  messageId: string | null;
  status: string;
}

// The server attaches the ephemeral CO-<n> identity derived in buildState;
// it is not part of the stored core Ask record.
export type AskState = Ask & { changeOrderId?: string | null };

export interface SessionState {
  backend: "live" | "fake";
  session: { id: string; simNow: string; messagesLeft: number };
  charter: Charter;
  thread: { messages: ThreadMessage[] };
  asks: AskState[];
  negotiations: NegotiationRecord[];
  ledger: Ledger;
  config: { k: number; lowConfidence: number; highConfidence: number; followupAfterHours: number };
}

export interface AccuracyMetrics {
  n: number;
  class_accuracy: number;
  clause_match_rate: number;
  price_within_35pct: number;
  confusion_matrix: number[][];
  manipulation_auto_replies: number;
}

export interface AccuracyGate {
  threshold: number;
  passed: boolean;
  mode: "three-way" | "two-way";
}

// Mirrors AccuracyPayload in src/service/accuracy.ts: metrics recomputed
// on the server from per-item results, plus the file's stored metrics
// echoed back (when present) so a disagreement can be shown.
export interface AccuracyPayload {
  metrics: AccuracyMetrics;
  n: number;
  class_accuracy: number;
  clause_match_rate: number;
  price_within_35pct: number;
  confusion_matrix: number[][];
  manipulation_auto_replies: number;
  classAccuracy: number;
  accuracy: number;
  itemCount: number;
  heldoutItemCount?: number;
  model?: string;
  k?: number;
  split?: string;
  startedAt?: string;
  started_at?: string;
  gate?: AccuracyGate;
  disclosure?: string;
  storedMetrics?: AccuracyMetrics;
  stored_metrics?: AccuracyMetrics;
  metricsMatch?: boolean | null;
}

export type FetchImpl = (input: string, init?: RequestInit) => Promise<Response>;

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
  }
}

// The owner surfaces catch errors by message; one class under both names.
export { ApiClientError as ApiRequestError };

const GENERIC_MESSAGE = "Something went wrong. Please try again.";

function serverErrorMessage(body: unknown): { code: string; message: string } | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }
  const error = (body as { error?: unknown }).error;
  if (error === null || typeof error !== "object" || Array.isArray(error)) {
    return null;
  }
  const record = error as { code?: unknown; message?: unknown };
  if (typeof record.message !== "string" || record.message.trim() === "") {
    return null;
  }
  return {
    code: typeof record.code === "string" && record.code !== "" ? record.code : "request_failed",
    message: record.message,
  };
}

async function requestSession(
  path: string,
  init: RequestInit,
  fetchImpl: FetchImpl,
): Promise<SessionState> {
  let response: Response;
  try {
    response = await fetchImpl(path, { ...init, credentials: "same-origin" });
  } catch {
    throw new ApiClientError(0, "network_error", "Could not reach the server. Please try again.");
  }
  if (!response.ok) {
    let parsed: { code: string; message: string } | null = null;
    try {
      parsed = serverErrorMessage(await response.json());
    } catch {
      parsed = null;
    }
    throw new ApiClientError(
      response.status,
      parsed?.code ?? "request_failed",
      parsed?.message ?? GENERIC_MESSAGE,
    );
  }
  try {
    return (await response.json()) as SessionState;
  } catch {
    throw new ApiClientError(response.status, "invalid_response", GENERIC_MESSAGE);
  }
}

const defaultFetch: FetchImpl = (input, init) => fetch(input, init);

export function getSession(fetchImpl: FetchImpl = defaultFetch): Promise<SessionState> {
  return requestSession("/api/session", { method: "GET" }, fetchImpl);
}

export function createSession(fetchImpl: FetchImpl = defaultFetch): Promise<SessionState> {
  return requestSession(
    "/api/session",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    },
    fetchImpl,
  );
}

export function advanceSession(
  days: number,
  fetchImpl: FetchImpl = defaultFetch,
): Promise<SessionState> {
  return requestSession(
    "/api/session/advance",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ days }),
    },
    fetchImpl,
  );
}

export function resetSession(fetchImpl: FetchImpl = defaultFetch): Promise<SessionState> {
  return requestSession(
    "/api/session",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reset: true }),
    },
    fetchImpl,
  );
}

export async function getAccuracy(fetchImpl: FetchImpl = defaultFetch): Promise<AccuracyPayload> {
  let response: Response;
  try {
    response = await fetchImpl("/api/accuracy", { method: "GET", credentials: "same-origin" });
  } catch {
    throw new ApiClientError(0, "network_error", "Could not reach the server. Please try again.");
  }
  if (!response.ok) {
    let parsed: { code: string; message: string } | null = null;
    try {
      parsed = serverErrorMessage(await response.json());
    } catch {
      parsed = null;
    }
    throw new ApiClientError(
      response.status,
      parsed?.code ?? "request_failed",
      parsed?.message ?? GENERIC_MESSAGE,
    );
  }
  try {
    return (await response.json()) as AccuracyPayload;
  } catch {
    throw new ApiClientError(response.status, "invalid_response", GENERIC_MESSAGE);
  }
}

export function postMessage(
  text: string,
  fetchImpl: FetchImpl = defaultFetch,
): Promise<SessionState> {
  return requestSession(
    "/api/session/messages",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    },
    fetchImpl,
  );
}

// First visit has no session yet: creating one seeds the charter and sets
// the cookie, so the owner surfaces can bootstrap with a single call.
export async function loadState(fetchImpl: FetchImpl = defaultFetch): Promise<SessionState> {
  try {
    return await getSession(fetchImpl);
  } catch (err) {
    if (err instanceof ApiClientError && err.status === 404) {
      return createSession(fetchImpl);
    }
    throw err;
  }
}

export type AskAction = "approve" | "edit" | "reject" | "negotiate" | "resolve" | "give";

export function postAskAction(
  askId: string,
  action: AskAction,
  body?: unknown,
  fetchImpl: FetchImpl = defaultFetch,
): Promise<SessionState> {
  return requestSession(
    `/api/asks/${encodeURIComponent(askId)}/${action}`,
    {
      method: "POST",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    fetchImpl,
  );
}

export function patchCharterRequest(
  body: unknown,
  fetchImpl: FetchImpl = defaultFetch,
): Promise<SessionState> {
  return requestSession(
    "/api/charter",
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    fetchImpl,
  );
}
