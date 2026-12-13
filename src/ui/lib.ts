import type { Ask, Charter, ClauseKind, DraftRecord, RateCardItem } from "../core/schemas.ts";

// Pure projections of Ask/Charter for the owner desk (PRD F10/F16). No DOM,
// no I/O, and never a decision: prices and balances come from the server and
// are only formatted here, never recomputed.

export interface AskQueues {
  flagged: Ask[];
  awaitingApproval: Ask[];
  negotiating: Ask[];
}

// Queue membership is by status alone, except a sent ask carrying an
// untouched nudge draft: the owner must approve that nudge, so it sits in
// Awaiting approval. Terminal asks appear in no queue.
export function partitionQueues(asks: Ask[]): AskQueues {
  const queues: AskQueues = { flagged: [], awaitingApproval: [], negotiating: [] };
  for (const ask of asks) {
    if (ask.status === "flagged") {
      queues.flagged.push(ask);
    } else if (
      ask.status === "quoted" ||
      ask.status === "approved" ||
      ask.status === "edited" ||
      (ask.status === "sent" && ask.drafts.some((draft) => draft.type === "nudge"))
    ) {
      queues.awaitingApproval.push(ask);
    } else if (ask.status === "negotiating") {
      queues.negotiating.push(ask);
    }
  }
  return queues;
}

// Mirrors pluralityClass in src/core/confidence.ts: the plurality count over
// the valid votes, against the configured denominator k (invalid and
// abstaining samples count against it).
export function voteText(ask: Ask, k: number): string {
  const counts = new Map<string, number>();
  for (const vote of ask.votes) {
    counts.set(vote, (counts.get(vote) ?? 0) + 1);
  }
  let best = 0;
  for (const count of counts.values()) {
    if (count > best) {
      best = count;
    }
  }
  return `${best} of ${k} samples agreed`;
}

export interface ConfidenceBand {
  lowConfidence: number;
  highConfidence: number;
}

// The P4/P1b band: only a unanimous vote clears highConfidence, so an ask in
// [lowConfidence, highConfidence) — 0.67 at k=3 — needs the owner's eye.
export function isLowConfidence(ask: Ask, config: ConfidenceBand): boolean {
  return ask.confidence >= config.lowConfidence && ask.confidence < config.highConfidence;
}

// Mirrors draftForStatus / approveAsk in src/service/owner-actions.ts:
// the draft the server would send on approval for this ask. A sent ask
// carrying a nudge draft approves by sending that nudge.
export function primaryDraftForAsk(ask: Ask): DraftRecord | undefined {
  const byType = (type: DraftRecord["type"]) => ask.drafts.find((draft) => draft.type === type);
  if (ask.status === "sent") {
    const nudge = byType("nudge");
    if (nudge) {
      return nudge;
    }
  }
  if (ask.status === "negotiating") {
    return (
      byType("hold_note") ?? byType("change_order") ?? byType("client_note") ?? ask.drafts.at(-1)
    );
  }
  if (ask.status === "flagged") {
    return ask.drafts.at(-1);
  }
  return byType("change_order") ?? byType("client_note") ?? ask.drafts.at(-1);
}

export interface ScopeLine {
  text: string;
  origin: string | null;
  kind: ClauseKind | null;
  clauseId: string | null;
}

export interface AskScopeLines {
  verified: ScopeLine[];
  dropped: string[];
}

// Verified citations resolve through the charter to the clause's source line
// (falling back to the clause text); unverified citations are the dropped
// ones the owner must see named as dropped (PRD principle 2).
export function scopeLinesForAsk(ask: Ask, charter: Charter): AskScopeLines {
  const verified: ScopeLine[] = [];
  const dropped: string[] = [];
  const seen = new Set<string>();
  const droppedSeen = new Set<string>();
  for (const entry of ask.clauses) {
    if (!entry.verified) {
      if (!droppedSeen.has(entry.quote)) {
        droppedSeen.add(entry.quote);
        dropped.push(entry.quote);
      }
      continue;
    }
    const clause =
      entry.id !== null
        ? charter.clauses.find((candidate) => candidate.id === entry.id)
        : undefined;
    const text = (clause ? (clause.sourceQuote ?? clause.text) : entry.quote).trim();
    if (text.length === 0 || seen.has(text)) {
      continue;
    }
    seen.add(text);
    verified.push({
      text,
      origin: clause?.origin ?? null,
      kind: clause?.kind ?? null,
      clauseId: clause?.id ?? entry.id,
    });
  }
  return { verified, dropped };
}

function trimNumber(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  if (Number.isInteger(rounded)) {
    return String(rounded);
  }
  return String(Number.parseFloat(rounded.toFixed(2)));
}

// Mirrors formatMoney in src/service/draft.ts (including the canonical
// no-space USD form) without importing the drafting service into the bundle.
export function formatMoney(amount: number, currency = "USD"): string {
  const trimmed = trimNumber(amount);
  const curr = currency.trim();
  if (curr === "$" || curr.toUpperCase() === "USD") {
    return `$${trimmed}`;
  }
  if (curr === "€" || curr === "£" || curr === "¥") {
    return `${curr}${trimmed}`;
  }
  const code = /^[A-Za-z]{3}$/.test(curr) ? curr.toUpperCase() : curr;
  return `${code} ${trimmed}`;
}

export function formatHours(hours: number): string {
  return `${trimNumber(hours)}h`;
}

// The stored estimate as priced by the server — formatted, never recomputed.
export function estimateText(ask: Ask, currency = "USD"): string | null {
  if (!ask.estimate) {
    return null;
  }
  const money = formatMoney(ask.estimate.price, currency);
  const hours = formatHours(ask.estimate.hours);
  return `Estimate: ${money} (${hours}, basis: ${ask.estimate.basis})`;
}

export interface CharterFormValues {
  hourlyRate: number;
  items: { name: string; hours: number }[];
  goodwillHoursPerMonth: number;
  perItemCapHours: number;
  autoReply: boolean;
}

// Stable identity for the editable charter settings: two freshly parsed
// states with equal rate-card/goodwill values share a key, so the charter
// form resyncs only on a real settings change, never on an identity-only
// state replacement (e.g. after an owner-desk action).
export function charterSettingsKey(charter: Pick<Charter, "rateCard" | "goodwill">): string {
  return JSON.stringify({ rateCard: charter.rateCard, goodwill: charter.goodwill });
}

export interface CharterItemEntry extends RateCardItem {
  // Unique even when an item name repeats: the plain name for the first
  // occurrence, `name#n` for later ones.
  key: string;
  // Position-based suffix for DOM ids and form state, since item names may
  // repeat or contain characters that are invalid in ids.
  position: string;
}

export function charterItemEntries(items: RateCardItem[]): CharterItemEntry[] {
  const seen = new Map<string, number>();
  return items.map((item, index) => {
    const occurrence = seen.get(item.name) ?? 0;
    seen.set(item.name, occurrence + 1);
    return {
      name: item.name,
      hours: item.hours,
      key: occurrence === 0 ? item.name : `${item.name}#${occurrence}`,
      position: String(index),
    };
  });
}

// The camelCase body patchCharter in src/service/owner-actions.ts accepts.
export function buildCharterPatch(form: CharterFormValues) {
  return {
    rateCard: {
      hourlyRate: form.hourlyRate,
      items: form.items.map((item) => ({ name: item.name, hours: item.hours })),
    },
    goodwill: {
      hoursPerMonth: form.goodwillHoursPerMonth,
      perItemCapHours: form.perItemCapHours,
      autoReply: form.autoReply,
    },
  };
}
