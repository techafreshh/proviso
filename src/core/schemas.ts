import { z } from "zod";
import { MAX_MESSAGE_CHARS } from "./config.ts";

// The §10 error code for an over-long client message.
export const MESSAGE_TOO_LONG = "message_too_long";

// Client messages are capped before they reach any prompt (PRD §9). The trimmed
// text is what downstream layers receive.
export const ClientMessageSchema = z.object({
  text: z.string().trim().min(1).max(MAX_MESSAGE_CHARS, { error: MESSAGE_TOO_LONG }),
});
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

// --- Domain / stored records (camelCase, matching the §10 state example) ---

export const ClauseKindSchema = z.enum(["deliverable", "revision", "exclusion", "boundary"]);
export type ClauseKind = z.infer<typeof ClauseKindSchema>;

export const ClauseOriginSchema = z.enum(["proposal", "owner_confirmed", "owner_added"]);
export type ClauseOrigin = z.infer<typeof ClauseOriginSchema>;

export const ClauseSchema = z.object({
  id: z.string().min(1),
  kind: ClauseKindSchema,
  text: z.string().min(1),
  sourceQuote: z.string().nullable(),
  origin: ClauseOriginSchema,
  // Code-set only: the model extraction schema deliberately omits this field.
  verified: z.boolean(),
});
export type Clause = z.infer<typeof ClauseSchema>;

export const RateCardItemSchema = z.object({
  name: z.string().min(1),
  hours: z.number().nonnegative(),
});
export type RateCardItem = z.infer<typeof RateCardItemSchema>;

export const RateCardSchema = z.object({
  hourlyRate: z.number().nonnegative(),
  items: z.array(RateCardItemSchema),
});
export type RateCard = z.infer<typeof RateCardSchema>;

export const GoodwillSettingsSchema = z.object({
  hoursPerMonth: z.number().nonnegative(),
  perItemCapHours: z.number().nonnegative(),
  autoReply: z.boolean(),
});
export type GoodwillSettings = z.infer<typeof GoodwillSettingsSchema>;

export const VoiceSchema = z.object({
  styleNotes: z.string(),
  sample: z.string(),
});
export type Voice = z.infer<typeof VoiceSchema>;

export const CharterSchema = z.object({
  id: z.string().min(1),
  project: z.string(),
  client: z.string(),
  currency: z.string().min(1),
  sourceText: z.string(),
  clauses: z.array(ClauseSchema),
  rateCard: RateCardSchema,
  goodwill: GoodwillSettingsSchema,
  voice: VoiceSchema,
  boundaryConfirmed: z.boolean(),
});
export type Charter = z.infer<typeof CharterSchema>;

export const AskKindSchema = z.enum(["deliverable", "revision", "question", "other"]);
export type AskKind = z.infer<typeof AskKindSchema>;

// The model's three-way classification. `goodwill-eligible` is derived in code.
export const ModelClassSchema = z.enum(["included", "quote", "ambiguous"]);
export type ModelClass = z.infer<typeof ModelClassSchema>;
export const ModelClassificationSchema = ModelClassSchema;
export type ModelClassification = ModelClass;

// The full class recorded on an ask once code has applied its rules.
export const AskClassSchema = z.enum(["included", "quote", "goodwill-eligible", "ambiguous"]);
export type AskClass = z.infer<typeof AskClassSchema>;

export const ManipulationSchema = z.object({
  suspected: z.boolean(),
  reason: z.string().nullable(),
  targets: z.array(z.string()),
});
export type Manipulation = z.infer<typeof ManipulationSchema>;

export const AskClauseSchema = z.object({
  id: z.string().nullable(),
  quote: z.string(),
  verified: z.boolean(),
});
export type AskClause = z.infer<typeof AskClauseSchema>;

export const EstimateBasisSchema = z.enum(["rate_card", "model"]);
export type EstimateBasis = z.infer<typeof EstimateBasisSchema>;

export const EstimateItemSchema = z.object({
  name: z.string(),
  hours: z.number().nonnegative(),
  price: z.number().nonnegative(),
  basis: EstimateBasisSchema,
});
export type EstimateItem = z.infer<typeof EstimateItemSchema>;

export const EstimateSchema = z.object({
  items: z.array(EstimateItemSchema),
  hours: z.number().nonnegative(),
  price: z.number().nonnegative(),
  basis: EstimateBasisSchema,
});
export type Estimate = z.infer<typeof EstimateSchema>;

export const DecisionRuleSchema = z.enum(["P0", "P1", "P1b", "P2", "P3", "P4", "P5"]);
export type DecisionRule = z.infer<typeof DecisionRuleSchema>;

export const DecisionActionSchema = z.enum(["flag", "answer", "included", "goodwill", "quote"]);
export type DecisionAction = z.infer<typeof DecisionActionSchema>;

export const DecisionSchema = z.object({
  rule: DecisionRuleSchema,
  action: DecisionActionSchema,
  by: z.literal("policy"),
});
export type Decision = z.infer<typeof DecisionSchema>;

export const DraftTypeSchema = z.enum([
  "change_order",
  "client_note",
  "goodwill_note",
  "nudge",
  "answer",
  "hold_note",
  "clarifying_question",
]);
export type DraftType = z.infer<typeof DraftTypeSchema>;

export const DraftRecordSchema = z.object({
  type: DraftTypeSchema,
  text: z.string(),
  // Set only when model prose was rejected for inventing an amount and the
  // plain code-written estimate replaced it (PRD F9). Absent = accepted.
  rejected: z.boolean().optional(),
});
export type DraftRecord = z.infer<typeof DraftRecordSchema>;

// A client's answer to an open change order (PRD F3): intent plus any counter
// on price, scope or timing. Recorded on the ask it answers.
export const ClientReplyCounterSchema = z.object({
  price: z.enum(["lower", "higher"]).nullable(),
  scope: z.string().nullable(),
  timing: z.string().nullable(),
});
export type ClientReplyCounter = z.infer<typeof ClientReplyCounterSchema>;

export const ClientReplySchema = z.object({
  intent: z.enum(["accepted", "declined", "negotiating"]),
  counter: ClientReplyCounterSchema.nullable(),
  messageId: z.string().min(1),
});
export type ClientReply = z.infer<typeof ClientReplySchema>;

export const AskStatusSchema = z.enum([
  "flagged",
  "quoted",
  "approved",
  "edited",
  "rejected",
  "sent",
  "accepted",
  "negotiating",
  "declined",
  "lapsed",
  "given",
  "logged",
  "superseded",
]);
export type AskStatus = z.infer<typeof AskStatusSchema>;

export const AskSchema = z.object({
  id: z.string().min(1),
  messageId: z.string().min(1),
  text: z.string(),
  kind: AskKindSchema,
  class: AskClassSchema,
  votes: z.array(ModelClassSchema),
  confidence: z.number().min(0).max(1),
  manipulation: ManipulationSchema,
  clauses: z.array(AskClauseSchema),
  grounded: z.boolean(),
  estimate: EstimateSchema.nullable(),
  decision: DecisionSchema.nullable(),
  status: AskStatusSchema,
  drafts: z.array(DraftRecordSchema),
  // Optional so records stored before reply detection parse unchanged.
  clientReply: ClientReplySchema.nullable().optional(),
  // Simulated-clock instant the current draft was sent to the client;
  // absent until an owner action sends it. Drives follow-up eligibility.
  sentAt: z.string().nullable().optional(),
  // Set when a nudge has been drafted so a change order is nudged at most
  // once, even after that nudge draft is consumed by approval.
  nudgedAt: z.string().nullable().optional(),
});
export type Ask = z.infer<typeof AskSchema>;

export const LedgerSchema = z.object({
  agreed: z.number().nonnegative(),
  quotedNotAgreed: z.number().nonnegative(),
  goodwillHoursGiven: z.number().nonnegative(),
  goodwillHoursPerMonth: z.number().nonnegative(),
});
export type Ledger = z.infer<typeof LedgerSchema>;
export type KPIs = Ledger;

// --- Model wire shapes (snake_case, exactly PRD §6; sent to the model verbatim) ---

export const ExtractCharterClauseSchema = z.object({
  id: z.string().min(1),
  kind: ClauseKindSchema,
  text: z.string().min(1),
  source_quote: z.string().nullable(),
  origin: ClauseOriginSchema,
});
export type ExtractCharterClause = z.infer<typeof ExtractCharterClauseSchema>;

export const ExtractCharterOutputSchema = z.object({
  project: z.string(),
  client: z.string(),
  currency: z.string().min(1),
  clauses: z.array(ExtractCharterClauseSchema),
  rate_card: z.object({
    hourly_rate: z.number().nonnegative(),
    items: z.array(RateCardItemSchema),
  }),
});
export type ExtractCharterOutput = z.infer<typeof ExtractCharterOutputSchema>;

export const UnderstandAskSchema = z.object({
  text: z.string(),
  kind: AskKindSchema,
  classification: ModelClassSchema,
  cited_quotes: z.array(z.string()),
  rate_card_items: z.array(z.string()),
  hours_guess: z.number().nonnegative().nullable(),
  rationale: z.string(),
});
export type UnderstandAsk = z.infer<typeof UnderstandAskSchema>;

export const UnderstandReplySchema = z.object({
  change_order_id: z.string(),
  intent: z.enum(["accepted", "declined", "negotiating"]),
  counter: ClientReplyCounterSchema.nullable(),
});
export type UnderstandReply = z.infer<typeof UnderstandReplySchema>;

export const UnderstandMessageOutputSchema = z.object({
  asks: z.array(UnderstandAskSchema),
  replies: z.array(UnderstandReplySchema),
  manipulation: ManipulationSchema,
});
export type UnderstandMessageOutput = z.infer<typeof UnderstandMessageOutputSchema>;

export const DraftOutputSchema = z.object({
  subject: z.string().nullable(),
  body: z.string(),
  bullets: z.array(z.string()),
});
export type DraftOutput = z.infer<typeof DraftOutputSchema>;

// Registry keyed by the three call-shape names (PRD §6).
export const MODEL_SCHEMAS = {
  extract_charter: ExtractCharterOutputSchema,
  understand_message: UnderstandMessageOutputSchema,
  draft: DraftOutputSchema,
} as const;

export type ModelShape = keyof typeof MODEL_SCHEMAS;

export function modelJsonSchema(shape: ModelShape) {
  return z.toJSONSchema(MODEL_SCHEMAS[shape]);
}
