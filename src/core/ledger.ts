import type { AskStatus, Ledger } from "./schemas.ts";
import { monthKey } from "./time.ts";

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface GoodwillState {
  month: string;
  hoursGiven: number;
}

export interface LedgerEntry {
  status: AskStatus;
  price: number | null;
  goodwillHours: number | null;
  at: string;
}

// The pending change-order lifecycle. `accepted` is the only agreed status;
// everything still in flight (or declined) is quoted-not-agreed.
const QUOTED_NOT_AGREED: ReadonlySet<AskStatus> = new Set([
  "quoted",
  "approved",
  "edited",
  "sent",
  "negotiating",
  "declined",
]);

export function computeLedger(
  entries: LedgerEntry[],
  opts: { goodwillHoursPerMonth: number; now: string },
): Ledger {
  const currentMonth = monthKey(opts.now);
  let agreed = 0;
  let quotedNotAgreed = 0;
  let goodwillHoursGiven = 0;
  for (const entry of entries) {
    const price = entry.price ?? 0;
    if (entry.status === "accepted") {
      agreed += price;
    } else if (QUOTED_NOT_AGREED.has(entry.status)) {
      quotedNotAgreed += price;
    }
    if (entry.goodwillHours !== null) {
      let entryMonth: string;
      try {
        entryMonth = monthKey(entry.at);
      } catch {
        continue;
      }
      if (entryMonth === currentMonth) {
        goodwillHoursGiven += entry.goodwillHours;
      }
    }
  }
  return {
    agreed: round2(agreed),
    quotedNotAgreed: round2(quotedNotAgreed),
    goodwillHoursGiven: round2(goodwillHoursGiven),
    goodwillHoursPerMonth: opts.goodwillHoursPerMonth,
  };
}

export function remainingGoodwillHours(state: GoodwillState, hoursPerMonth: number): number {
  return Math.max(0, round2(hoursPerMonth - state.hoursGiven));
}

// Rolls the month first, then debits only if the hours fit. An over-budget
// debit is refused with the rolled state unchanged: the balance can never go
// negative, and the ask becomes a quote instead (in apply).
export function debitGoodwill(
  state: GoodwillState,
  hours: number,
  hoursPerMonth: number,
  now: string,
): { ok: boolean; state: GoodwillState; remainingHours: number } {
  const currentMonth = monthKey(now);
  const rolled: GoodwillState =
    state.month === currentMonth
      ? { month: state.month, hoursGiven: state.hoursGiven }
      : { month: currentMonth, hoursGiven: 0 };
  if (
    !Number.isFinite(hours) ||
    hours < 0 ||
    hours > remainingGoodwillHours(rolled, hoursPerMonth)
  ) {
    return {
      ok: false,
      state: rolled,
      remainingHours: remainingGoodwillHours(rolled, hoursPerMonth),
    };
  }
  const next: GoodwillState = {
    month: rolled.month,
    hoursGiven: round2(rolled.hoursGiven + hours),
  };
  return { ok: true, state: next, remainingHours: remainingGoodwillHours(next, hoursPerMonth) };
}

export function goodwillMoneyEquivalent(hoursGiven: number, hourlyRate: number): number {
  return round2(hoursGiven * hourlyRate);
}
