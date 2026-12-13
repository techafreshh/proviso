import { CONFIG, DEFAULT_MODEL_ID } from "../core/config.ts";
import { ClientMessageSchema, type ModelShape, modelJsonSchema } from "../core/schemas.ts";
import {
  type DraftInput,
  type ExtractCharterInput,
  type ModelClient,
  parseDraftOutput,
  parseExtractCharterOutput,
  parseUnderstandMessageOutput,
  type UnderstandMessageInput,
} from "./client.ts";
import { FakeModelClient } from "./fake.ts";
import {
  buildDraftMessages,
  buildExtractCharterMessages,
  buildUnderstandMessages,
  type ChatMessage,
} from "./prompts.ts";

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 500;
const RETRY_AFTER_CAP_MS = 30_000;

export class LlmConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmConfigError";
  }
}

// Carries the shape and HTTP status only: never the key, never the body.
export class LlmError extends Error {
  readonly shape: string;
  readonly status: number | null;

  constructor(shape: string, status: number | null, detail: string) {
    super(
      `Live model call failed for ${shape}${status === null ? "" : ` (HTTP ${status})`}: ${detail}`,
    );
    this.name = "LlmError";
    this.shape = shape;
    this.status = status;
  }
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;
export type SleepFn = (ms: number) => Promise<void>;

export interface LiveModelClientOptions {
  apiKey: string;
  model?: string;
  rpm?: number;
  timeoutMs?: number;
  fetchFn?: FetchFn;
  now?: () => number;
  sleep?: SleepFn;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// OpenAI-compatible strict mode needs every object closed and fully required.
// Zod's JSON Schema already does this for our shapes; normalise anyway so the
// guarantee does not depend on the generator version.
export function toStrictJsonSchema(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => toStrictJsonSchema(item));
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(record)) {
    if (key === "$schema") {
      continue;
    }
    out[key] = toStrictJsonSchema(child);
  }
  const properties = out.properties;
  if (properties !== null && typeof properties === "object" && !Array.isArray(properties)) {
    out.additionalProperties = false;
    out.required = Object.keys(properties);
  }
  return out;
}

interface AttemptFailure {
  status: number | null;
  detail: string;
  retryAfterMs: number | null;
}

export class LiveModelClient implements ModelClient {
  readonly backend = "live" as const;
  private readonly apiKey: string;
  readonly model: string;
  private readonly rpm: number;
  private readonly timeoutMs: number;
  private readonly fetchFn: FetchFn;
  private readonly now: () => number;
  private readonly sleep: SleepFn;
  // Serialized promise chain: each request start waits its turn, so starts
  // are spaced at least 60000/rpm apart per client instance. The limiter is
  // per-instance (two clients allow 2x rpm); the CLI constructs exactly one
  // client per run, so the cap holds for this issue's entrypoints. Any
  // future server wiring must reuse a single client per process (or inject
  // a shared limiter) for the global PROVISO_RPM cap to hold.
  private chain: Promise<void> = Promise.resolve();
  private nextStartAt = 0;

  constructor(options: LiveModelClientOptions) {
    const key = options.apiKey.trim();
    if (key.length === 0) {
      throw new LlmConfigError("OPENROUTER_API_KEY is required for the live model backend.");
    }
    this.apiKey = key;
    this.model = (options.model ?? "").trim() || DEFAULT_MODEL_ID;
    this.rpm = options.rpm !== undefined && options.rpm > 0 ? options.rpm : CONFIG.rpm;
    this.timeoutMs =
      options.timeoutMs !== undefined && options.timeoutMs > 0
        ? options.timeoutMs
        : CONFIG.llmTimeoutMs;
    this.fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
  }

  private acquireSlot(): Promise<void> {
    const interval = 60_000 / this.rpm;
    const run = async (): Promise<void> => {
      const wait = this.nextStartAt - this.now();
      if (wait > 0) {
        await this.sleep(wait);
      }
      this.nextStartAt = Math.max(this.now(), this.nextStartAt) + interval;
    };
    const acquired = this.chain.then(run, run);
    this.chain = acquired.then(
      () => undefined,
      () => undefined,
    );
    return acquired;
  }

  private async callShape(
    shape: ModelShape,
    messages: ChatMessage[],
    temperature: number,
  ): Promise<unknown> {
    const body = {
      model: this.model,
      messages,
      temperature,
      stream: false,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: shape,
          strict: true,
          schema: toStrictJsonSchema(modelJsonSchema(shape)),
        },
      },
      provider: { require_parameters: true },
    };

    let failure: AttemptFailure = { status: null, detail: "no attempt made", retryAfterMs: null };
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 0) {
        await this.sleep(failure.retryAfterMs ?? RETRY_DELAY_MS);
      }
      await this.acquireSlot();
      const outcome = await this.attemptOnce(shape, body);
      if (outcome.ok) {
        return outcome.value;
      }
      failure = outcome.failure;
    }
    throw new LlmError(shape, failure.status, failure.detail);
  }

  private nonOkFailure(response: Response): { ok: false; failure: AttemptFailure } {
    let retryAfterMs: number | null = null;
    if (response.status === 429) {
      const raw = response.headers.get("retry-after");
      const seconds = raw === null ? Number.NaN : Number.parseFloat(raw);
      if (Number.isFinite(seconds) && seconds >= 0) {
        retryAfterMs = Math.min(seconds * 1000, RETRY_AFTER_CAP_MS);
      }
    }
    return {
      ok: false,
      failure: { status: response.status, detail: "non-2xx response", retryAfterMs },
    };
  }

  private async attemptOnce(
    shape: ModelShape,
    body: unknown,
  ): Promise<{ ok: true; value: unknown } | { ok: false; failure: AttemptFailure }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    let payload: unknown;
    try {
      response = await this.fetchFn(OPENROUTER_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) {
        return this.nonOkFailure(response);
      }
      // The timer stays armed until the body is consumed, so LLM_TIMEOUT_MS
      // bounds a stalled body too, not just time-to-headers.
      try {
        payload = await response.json();
      } catch {
        return {
          ok: false,
          failure: {
            status: response.status,
            detail: "response was not JSON",
            retryAfterMs: null,
          },
        };
      }
    } catch {
      return {
        ok: false,
        failure: { status: null, detail: "network error or timeout", retryAfterMs: null },
      };
    } finally {
      clearTimeout(timer);
    }

    const content = extractContent(payload);
    if (content === null) {
      return {
        ok: false,
        failure: {
          status: response.status,
          detail: "response carried no message content",
          retryAfterMs: null,
        },
      };
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(content);
    } catch {
      return {
        ok: false,
        failure: { status: response.status, detail: "content was not JSON", retryAfterMs: null },
      };
    }

    try {
      // Second gate after strict mode: Zod validation. A bad sample is
      // discarded down the retry path, never prose-parsed.
      validateShape(shape, parsedJson);
    } catch {
      return {
        ok: false,
        failure: {
          status: response.status,
          detail: "content failed schema validation",
          retryAfterMs: null,
        },
      };
    }
    return { ok: true, value: parsedJson };
  }

  async extractCharter(input: ExtractCharterInput): Promise<unknown> {
    return this.callShape("extract_charter", buildExtractCharterMessages(input), 0);
  }

  async understandMessage(input: UnderstandMessageInput): Promise<unknown> {
    // Mirror FakeModelClient: the cap is enforced in core before prompting.
    // `input.sample` is ignored; real sampling comes from temperature.
    const { text } = ClientMessageSchema.parse({ text: input.message });
    return this.callShape(
      "understand_message",
      buildUnderstandMessages({ ...input, message: text }),
      CONFIG.temperature,
    );
  }

  async draft(input: DraftInput): Promise<unknown> {
    return this.callShape("draft", buildDraftMessages(input), CONFIG.temperature);
  }
}

function validateShape(shape: ModelShape, value: unknown): void {
  if (shape === "extract_charter") {
    parseExtractCharterOutput(value);
  } else if (shape === "understand_message") {
    parseUnderstandMessageOutput(value);
  } else {
    parseDraftOutput(value);
  }
}

function extractContent(payload: unknown): string | null {
  if (payload === null || typeof payload !== "object") {
    return null;
  }
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return null;
  }
  const first = choices[0] as { message?: { content?: unknown } } | null;
  const content = first?.message?.content;
  return typeof content === "string" && content.length > 0 ? content : null;
}

export interface CreateModelClientDeps {
  fetchFn?: FetchFn;
  now?: () => number;
  sleep?: SleepFn;
}

function parsePositiveInt(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

// The only env reader for model selection. `fake` when no key is present,
// else `live`, unless PROVISO_LLM says otherwise explicitly.
export function createModelClient(
  env: Record<string, string | undefined> = process.env,
  deps: CreateModelClientDeps = {},
): ModelClient {
  const selection = (env.PROVISO_LLM ?? "").trim().toLowerCase();
  const apiKey = (env.OPENROUTER_API_KEY ?? "").trim();

  if (selection === "fake") {
    return new FakeModelClient();
  }
  if (selection === "live" || selection === "") {
    if (selection === "live" && apiKey.length === 0) {
      throw new LlmConfigError(
        "PROVISO_LLM=live requires OPENROUTER_API_KEY to be set in the environment.",
      );
    }
    if (apiKey.length === 0) {
      return new FakeModelClient();
    }
    return new LiveModelClient({
      apiKey,
      model: (env.PROVISO_MODEL ?? "").trim() || undefined,
      rpm: parsePositiveInt(env.PROVISO_RPM),
      timeoutMs: parsePositiveInt(env.LLM_TIMEOUT_MS),
      fetchFn: deps.fetchFn,
      now: deps.now,
      sleep: deps.sleep,
    });
  }
  throw new LlmConfigError(`Unknown PROVISO_LLM value "${env.PROVISO_LLM}". Use "fake" or "live".`);
}
