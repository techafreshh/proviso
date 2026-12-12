-- Daily model-call counter (PRD F17 spend guardrail). Keyed by UTC day;
-- the service increments it before spending calls and stops at the cap.

CREATE TABLE IF NOT EXISTS model_calls (
  day TEXT PRIMARY KEY,
  calls INTEGER NOT NULL
);
