import type { Ask, Charter } from "../core/schemas.ts";
import type { SessionRecord, Store } from "../store/store.ts";

// The one goodwill debit at effect time (PRD §6 pattern 3): the per-ask cap
// is re-checked here, then the store's atomic tryDebitGoodwill re-checks
// the month's remaining budget, so the balance can never go negative. The
// month comes from the simulated clock, so a clock advance into a new
// month starts a fresh balance automatically.

export type ApplyGoodwillResult =
  { ok: true } | { ok: false; code: "goodwill_cap_exceeded" | "goodwill_budget_exceeded" };

export async function applyGoodwillGive(
  deps: { store: Store; newId: () => string },
  session: SessionRecord,
  charter: Charter,
  ask: Ask,
): Promise<ApplyGoodwillResult> {
  const estimate = ask.estimate;
  if (!estimate || estimate.hours > charter.goodwill.perItemCapHours) {
    return { ok: false, code: "goodwill_cap_exceeded" };
  }
  const debited = await deps.store.tryDebitGoodwill({
    id: deps.newId(),
    sessionId: session.id,
    askId: ask.id,
    hours: estimate.hours,
    at: session.simNow,
  });
  if (!debited) {
    return { ok: false, code: "goodwill_budget_exceeded" };
  }
  return { ok: true };
}
