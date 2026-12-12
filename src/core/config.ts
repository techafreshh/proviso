// Centralised thresholds and caps (PRD §9). Pure constants: no env reads here,
// so the decision core stays environment-free and the defaults are auditable.
export const K = 3;
export const TEMPERATURE = 0.7;
export const LOW_CONFIDENCE = 0.55;
export const HIGH_CONFIDENCE = 0.8;
export const FOLLOWUP_AFTER_HOURS = 72;
export const MAX_MESSAGES_PER_SESSION = 40;
export const MAX_MESSAGE_CHARS = 300;
export const MODEL_CALLS_PER_DAY = 2000;
export const LLM_TIMEOUT_MS = 20000;
export const DEFAULT_MODEL_ID = "meta/muse-ember-1.1:free";
export const DEFAULT_RPM = 18;

export const CONFIG = {
  k: K,
  temperature: TEMPERATURE,
  lowConfidence: LOW_CONFIDENCE,
  highConfidence: HIGH_CONFIDENCE,
  followupAfterHours: FOLLOWUP_AFTER_HOURS,
  maxMessagesPerSession: MAX_MESSAGES_PER_SESSION,
  maxMessageChars: MAX_MESSAGE_CHARS,
  modelCallsPerDay: MODEL_CALLS_PER_DAY,
  llmTimeoutMs: LLM_TIMEOUT_MS,
  model: DEFAULT_MODEL_ID,
  rpm: DEFAULT_RPM,
} as const;

export type Config = typeof CONFIG;
