import { describe, expect, it } from "vitest";
import {
  computeLedger,
  debitGoodwill,
  type GoodwillState,
  goodwillMoneyEquivalent,
  type LedgerEntry,
  remainingGoodwillHours,
} from "../src/core/ledger.ts";
import { advanceDays } from "../src/core/time.ts";

const NOW = "2026-01-13T09:12:00Z";

function entry(overrides: Partial<LedgerEntry>): LedgerEntry {
  return { status: "quoted", price: null, goodwillHours: null, at: NOW, ...overrides };
}

describe("computeLedger", () => {
  it("counts Agreed from accepted change orders only", () => {
    const ledger = computeLedger(
      [
        entry({ status: "accepted", price: 600 }),
        entry({ status: "accepted", price: 120.5 }),
        entry({ status: "sent", price: 999 }),
        entry({ status: "declined", price: 888 }),
      ],
      { goodwillHoursPerMonth: 2, now: NOW },
    );
    expect(ledger.agreed).toBe(720.5);
  });

  it("counts Quoted-not-agreed from pending and declined change orders", () => {
    const ledger = computeLedger(
      [
        entry({ status: "quoted", price: 100 }),
        entry({ status: "approved", price: 50 }),
        entry({ status: "edited", price: 25 }),
        entry({ status: "sent", price: 75 }),
        entry({ status: "negotiating", price: 60 }),
        entry({ status: "declined", price: 200 }),
        entry({ status: "accepted", price: 5000 }),
        entry({ status: "rejected", price: 777 }),
        entry({ status: "flagged", price: 666 }),
        entry({ status: "given", price: 555 }),
      ],
      { goodwillHoursPerMonth: 2, now: NOW },
    );
    expect(ledger.quotedNotAgreed).toBe(510);
    expect(ledger.agreed).toBe(5000);
  });

  it("counts goodwill given only in the current simulated month", () => {
    const ledger = computeLedger(
      [
        entry({ status: "given", goodwillHours: 0.5, at: "2026-01-05T00:00:00Z" }),
        entry({ status: "given", goodwillHours: 1, at: "2025-12-20T00:00:00Z" }),
        entry({ status: "given", goodwillHours: null, at: NOW }),
        entry({ status: "quoted", price: 10, at: NOW }),
      ],
      { goodwillHoursPerMonth: 2, now: NOW },
    );
    expect(ledger).toEqual({
      agreed: 0,
      quotedNotAgreed: 10,
      goodwillHoursGiven: 0.5,
      goodwillHoursPerMonth: 2,
    });
  });
});

describe("goodwill balance", () => {
  it("reports the remaining hours, floored at zero", () => {
    expect(remainingGoodwillHours({ month: "2026-01", hoursGiven: 0.5 }, 2)).toBe(1.5);
    expect(remainingGoodwillHours({ month: "2026-01", hoursGiven: 5 }, 2)).toBe(0);
  });

  it("debits hours that fit, including an exact fit to zero", () => {
    const state: GoodwillState = { month: "2026-01", hoursGiven: 0.5 };
    const result = debitGoodwill(state, 1.5, 2, NOW);
    expect(result).toEqual({
      ok: true,
      state: { month: "2026-01", hoursGiven: 2 },
      remainingHours: 0,
    });
  });

  it("refuses an over-budget debit and leaves the state unchanged", () => {
    const state: GoodwillState = { month: "2026-01", hoursGiven: 0.5 };
    const result = debitGoodwill(state, 2, 2, NOW);
    expect(result.ok).toBe(false);
    expect(result.state).toEqual(state);
    expect(result.remainingHours).toBe(1.5);
  });

  it("refuses negative and non-finite hours", () => {
    const state: GoodwillState = { month: "2026-01", hoursGiven: 0 };
    expect(debitGoodwill(state, -1, 2, NOW).ok).toBe(false);
    expect(debitGoodwill(state, Number.NaN, 2, NOW).ok).toBe(false);
  });

  it("starts a fresh balance in a new month, rolling even when the debit is refused", () => {
    const state: GoodwillState = { month: "2026-01", hoursGiven: 2 };
    const february = "2026-02-01T00:00:00Z";
    expect(debitGoodwill(state, 0.5, 2, february)).toEqual({
      ok: true,
      state: { month: "2026-02", hoursGiven: 0.5 },
      remainingHours: 1.5,
    });
    const refused = debitGoodwill(state, 5, 2, february);
    expect(refused.ok).toBe(false);
    expect(refused.state).toEqual({ month: "2026-02", hoursGiven: 0 });
    expect(refused.remainingHours).toBe(2);
  });

  it("computes the money equivalent of goodwill given", () => {
    expect(goodwillMoneyEquivalent(0.5, 60)).toBe(30);
    expect(goodwillMoneyEquivalent(1.25, 33.333)).toBe(41.67);
  });
});

describe("goodwill property test", () => {
  it("never goes negative over random debit sequences with month rollovers", () => {
    // mulberry32: a tiny seeded PRNG so the sequence is deterministic.
    let seed = 0x9e3779b9;
    const next = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const hoursPerMonth = 2;
    let state: GoodwillState = { month: "2026-01", hoursGiven: 0 };
    let now = "2026-01-01T00:00:00Z";
    for (let step = 0; step < 600; step += 1) {
      if (next() < 0.15) {
        now = advanceDays(now, 1 + Math.floor(next() * 20));
      }
      const hours = Math.round(next() * 300) / 100;
      const result = debitGoodwill(state, hours, hoursPerMonth, now);
      state = result.state;
      const remaining = remainingGoodwillHours(state, hoursPerMonth);
      expect(result.remainingHours).toBe(remaining);
      expect(remaining).toBeGreaterThanOrEqual(0);
      expect(state.hoursGiven).toBeGreaterThanOrEqual(0);
      expect(state.hoursGiven).toBeLessThanOrEqual(hoursPerMonth);
      expect(state.month).toBe(now.slice(0, 7));
      if (!result.ok) {
        // A refused debit must not record any hours beyond the month roll.
        expect(state.hoursGiven).toBeLessThanOrEqual(hoursPerMonth);
      }
    }
  });
});
