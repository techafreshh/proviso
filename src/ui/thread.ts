import { pluralityClass } from "../core/confidence.ts";
import { MAX_MESSAGE_CHARS } from "../core/config.ts";
import type { Ask, AskStatus, ClauseKind, ClauseOrigin, DraftRecord } from "../core/schemas.ts";
import seed from "../seed/northside.json";
import type { AskState, SessionState } from "./api.ts";

// Pure view model over the server state: every rendering decision below is a
// formatting or visibility choice over values the server already computed.
// Nothing here prices, classifies, or decides anything.

export type InboxView = "client" | "owner";

export const SUGGESTED_CHIPS: string[] = [...(seed.chips as string[])];

export interface ComposerState {
  displayCount: number;
  counterLabel: string;
  overLimit: boolean;
  canSubmit: boolean;
  limitMessage: string | null;
}

// The textarea deliberately has no maxLength attribute, so over-limit text
// can actually be typed and the block observed; the counter caps at the
// limit instead of counting past it.
export function composerState(text: string, maxChars: number = MAX_MESSAGE_CHARS): ComposerState {
  const overLimit = text.length > maxChars;
  const displayCount = Math.min(text.length, maxChars);
  return {
    displayCount,
    counterLabel: `${displayCount}/${maxChars}`,
    overLimit,
    canSubmit: !overLimit && text.trim().length > 0,
    limitMessage: overLimit
      ? `Over the ${maxChars}-character limit — keep it to ${maxChars} characters or fewer.`
      : null,
  };
}

function trimNumber(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  if (Number.isInteger(rounded)) {
    return String(rounded);
  }
  return String(Number.parseFloat(rounded.toFixed(2)));
}

// Display formatting only, mirroring formatMoney in src/service/draft.ts:
// the amount itself always comes from ask.estimate on the server.
export function formatServerMoney(price: number, currency = "USD"): string {
  const trimmed = trimNumber(price);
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

export function formatServerHours(hours: number): string {
  return `${trimNumber(hours)}h`;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

// One fixed-zone format for every simulated time on screen: built from UTC
// getters so a viewer's locale cannot shift it, and the raw ISO string is
// never rendered.
export function formatSimulatedTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = MONTHS[date.getUTCMonth()];
  const hours = String(date.getUTCHours()).padStart(2, "0");
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  return `${day} ${month}, ${hours}:${minutes} UTC`;
}

export interface ScopeLine {
  clauseId: string | null;
  kind: ClauseKind | null;
  origin: ClauseOrigin | null;
  line: string;
}

export interface ClientMessageEntry {
  kind: "client";
  key: string;
  id: string;
  text: string;
}

export interface SentNoteEntry {
  kind: "sent";
  key: string;
  id: string;
  text: string;
}

export interface DecisionEntry {
  kind: "decision";
  key: string;
  askId: string;
  changeOrderId: string | null;
  text: string;
  // True when this ask is restricted to the owner: suspected manipulation,
  // a flag (P0), or a flagged status. In Client view such a card renders
  // only its one-line notice; reason, drafts, price and scope stay hidden.
  restricted: boolean;
  ownerOnly: boolean;
  clientNotice: string | null;
  statusLabel: string;
  rule: string | null;
  askClass: string;
  askKind: string;
  formattedPrice: string | null;
  estimateDetail: string | null;
  scopeLines: ScopeLine[];
  droppedCitations: string[];
  voteLabel: string | null;
  confidenceLabel: string | null;
  manipulationReason: string | null;
  // Full drafts render only in Owner view. The goodwill note is the single
  // client-visible draft (PRD rule P2) and is exposed separately.
  drafts: DraftRecord[];
  goodwillNote: string | null;
}

export type ThreadEntry = ClientMessageEntry | SentNoteEntry | DecisionEntry;

export function statusLabelFor(ask: Ask): string {
  const byStatus: Record<AskStatus, string> = {
    flagged: "With the owner — checking the scope",
    quoted: "Draft — waiting for owner approval · not sent yet",
    approved: "Approved by the owner",
    edited: "Edited by the owner",
    rejected: "Rejected — nothing was sent",
    sent: "Sent to the client",
    accepted: "Accepted",
    negotiating: "Negotiating — with the owner",
    declined: "Declined",
    lapsed: "Lapsed",
    given: "On the house — no charge",
    logged: "Included in the agreed scope",
    superseded: "Superseded by a newer quote",
  };
  return byStatus[ask.status];
}

function scopeLinesFor(ask: Ask, state: SessionState): ScopeLine[] {
  const lines: ScopeLine[] = [];
  for (const entry of ask.clauses) {
    if (!entry.verified) {
      continue;
    }
    const clause =
      entry.id !== null
        ? (state.charter.clauses.find((candidate) => candidate.id === entry.id) ?? null)
        : null;
    // Mirrors verifiedLinesFor in src/service/draft.ts: the charter clause's
    // source quote wins so the card shows the verbatim line it rests on.
    const line = (clause?.sourceQuote ?? clause?.text ?? entry.quote).trim();
    if (line.length === 0) {
      continue;
    }
    lines.push({
      clauseId: clause?.id ?? entry.id,
      kind: clause?.kind ?? null,
      origin: clause?.origin ?? null,
      line,
    });
  }
  return lines;
}

function voteLabelFor(ask: Ask, k: number): string | null {
  if (ask.votes.length === 0) {
    return null;
  }
  const { winner } = pluralityClass(ask.votes, k);
  const count = ask.votes.filter((vote) => vote === winner).length;
  return `${count} of ${k} samples agreed`;
}

function decisionEntryFor(ask: AskState, state: SessionState, view: InboxView): DecisionEntry {
  const isManipulation = ask.manipulation.suspected;
  const restricted = isManipulation || ask.status === "flagged" || ask.decision?.rule === "P0";
  const ownerOnly = restricted && view === "client";
  const goodwillDraft = ask.drafts.find((draft) => draft.type === "goodwill_note") ?? null;
  const showAsGiven = ask.status === "given" && goodwillDraft !== null;

  let formattedPrice: string | null = null;
  let estimateDetail: string | null = null;
  if (!ownerOnly && ask.estimate) {
    const { estimate } = ask;
    estimateDetail = `${formatServerHours(estimate.hours)} · basis: ${estimate.basis}`;
    // A given ask is no-charge work: its server price is not shown as an amount due.
    if (!showAsGiven && estimate.price > 0) {
      formattedPrice = formatServerMoney(estimate.price, state.charter.currency);
    }
  }

  return {
    kind: "decision",
    key: `ask-${ask.id}`,
    askId: ask.id,
    changeOrderId: ownerOnly ? null : (ask.changeOrderId ?? null),
    text: ask.text,
    restricted,
    ownerOnly,
    clientNotice: ownerOnly
      ? isManipulation
        ? "Owner only — flagged for the owner"
        : "With the owner — checking the scope"
      : null,
    statusLabel: statusLabelFor(ask),
    rule: ask.decision?.rule ?? null,
    askClass: ask.class,
    askKind: ask.kind,
    formattedPrice,
    estimateDetail,
    scopeLines: ownerOnly ? [] : scopeLinesFor(ask, state),
    droppedCitations:
      view === "owner" ? ask.clauses.filter((entry) => !entry.verified).map((e) => e.quote) : [],
    voteLabel: voteLabelFor(ask, state.config.k),
    confidenceLabel: `${Math.round(ask.confidence * 100)}% confidence`,
    manipulationReason: view === "owner" ? ask.manipulation.reason : null,
    drafts: view === "owner" ? [...ask.drafts] : [],
    goodwillNote: showAsGiven ? (goodwillDraft?.text ?? null) : null,
  };
}

// Interleaves asks under the client message that produced them, mirroring
// the stored thread order. Owner messages (appended only by owner actions
// on the server) render verbatim as sent notes.
export function buildThreadEntries(state: SessionState, view: InboxView): ThreadEntry[] {
  const asksByMessageId = new Map<string, AskState[]>();
  for (const ask of state.asks) {
    const group = asksByMessageId.get(ask.messageId) ?? [];
    group.push(ask);
    asksByMessageId.set(ask.messageId, group);
  }

  const entries: ThreadEntry[] = [];
  const placed = new Set<string>();
  for (const message of state.thread.messages) {
    if (message.role === "client") {
      entries.push({
        kind: "client",
        key: `msg-${message.id}`,
        id: message.id,
        text: message.text,
      });
      for (const ask of asksByMessageId.get(message.id) ?? []) {
        entries.push(decisionEntryFor(ask, state, view));
        placed.add(ask.id);
      }
    } else {
      entries.push({ kind: "sent", key: `msg-${message.id}`, id: message.id, text: message.text });
    }
  }
  // Defensive: asks whose message is missing still render, at the end.
  for (const ask of state.asks) {
    if (!placed.has(ask.id)) {
      entries.push(decisionEntryFor(ask, state, view));
    }
  }
  return entries;
}

export function isDecisionEntry(entry: ThreadEntry): entry is DecisionEntry {
  return entry.kind === "decision";
}
