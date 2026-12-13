import {
  type DraftOutput,
  DraftOutputSchema,
  type ExtractCharterOutput,
  ExtractCharterOutputSchema,
  type UnderstandMessageOutput,
  UnderstandMessageOutputSchema,
} from "../core/schemas.ts";
import type { DraftType } from "../core/types.ts";

export interface ExtractCharterInput {
  proposalText: string;
}

export interface UnderstandMessageInput {
  charterDigest: string;
  recentThread: string[];
  message: string;
  sample?: number;
}

// Deliberately carries no price or amount fields: amounts are computed by code
// and injected into drafts later (PRD principle 6).
export interface DraftInput {
  draftType: DraftType;
  askText: string;
  verifiedLines: string[];
  styleNotes: string;
  // Owner's sample wording, carried into the prompt so the model can match
  // voice. Carries no amounts; code still injects every amount afterwards.
  voiceSample?: string;
  sample?: number;
}

export type ModelBackend = "live" | "fake";

// Methods return raw, unvalidated model output so callers can run the schema
// parse themselves and discard a bad sample instead of crashing (PRD §6).
export interface ModelClient {
  readonly backend: ModelBackend;
  extractCharter(input: ExtractCharterInput): Promise<unknown>;
  understandMessage(input: UnderstandMessageInput): Promise<unknown>;
  draft(input: DraftInput): Promise<unknown>;
}

export function parseExtractCharterOutput(value: unknown): ExtractCharterOutput {
  return ExtractCharterOutputSchema.parse(value);
}

export function parseUnderstandMessageOutput(value: unknown): UnderstandMessageOutput {
  return UnderstandMessageOutputSchema.parse(value);
}

export function parseDraftOutput(value: unknown): DraftOutput {
  return DraftOutputSchema.parse(value);
}
