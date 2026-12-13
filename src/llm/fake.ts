import fixtures from "../../tests/fixtures/model-fixtures.json" with { type: "json" };
import { ClientMessageSchema } from "../core/schemas.ts";
import type {
  DraftInput,
  ExtractCharterInput,
  ModelClient,
  UnderstandMessageInput,
} from "./client.ts";

// Recorded outputs keyed by normalised input. Fixtures are imported as JSON so
// the fake stays portable (no node:fs; it must also bundle for the Worker).
export interface ModelFixtureRegistry {
  extract_charter: Record<string, unknown>;
  understand_message: Record<string, unknown[]>;
  draft: Record<string, unknown>;
}

const defaultRegistry = fixtures as unknown as ModelFixtureRegistry;

export function normaliseInputKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export class FakeFixtureNotFoundError extends Error {
  readonly key: string;

  constructor(key: string, shape?: string) {
    super(
      shape
        ? `No fake fixture recorded for ${shape} input "${key}".`
        : `No fake fixture recorded for input "${key}".`,
    );
    this.name = "FakeFixtureNotFoundError";
    this.key = key;
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class FakeModelClient implements ModelClient {
  readonly backend = "fake" as const;
  private readonly registry: ModelFixtureRegistry;

  constructor(registry: ModelFixtureRegistry = defaultRegistry) {
    this.registry = registry;
  }

  async extractCharter(input: ExtractCharterInput): Promise<unknown> {
    const key = normaliseInputKey(input.proposalText);
    const fixture = this.registry.extract_charter[key];
    if (fixture === undefined) {
      throw new FakeFixtureNotFoundError(key, "extract_charter");
    }
    return clone(fixture);
  }

  async understandMessage(input: UnderstandMessageInput): Promise<unknown> {
    // The 300-character cap is enforced in core before any fixture lookup, so an
    // over-long message is rejected even when no fixture exists for it.
    const { text } = ClientMessageSchema.parse({ text: input.message });
    // Lookup keys on the normalised message only; charter digest and recent
    // thread are accepted inputs but do not select a fixture.
    const key = normaliseInputKey(text);
    const samples = this.registry.understand_message[key];
    const sample = input.sample ?? 0;
    if (samples === undefined || sample < 0 || sample >= samples.length) {
      throw new FakeFixtureNotFoundError(key, "understand_message");
    }
    return clone(samples[sample]);
  }

  async draft(input: DraftInput): Promise<unknown> {
    const key = `${input.draftType}:${normaliseInputKey(input.askText)}`;
    const fixture = this.registry.draft[key];
    if (fixture === undefined) {
      throw new FakeFixtureNotFoundError(key, "draft");
    }
    return clone(fixture);
  }
}
