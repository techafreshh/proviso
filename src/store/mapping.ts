import {
  type Ask,
  AskSchema,
  type Charter,
  CharterSchema,
  type Clause,
  type DecisionAction,
  type DecisionRule,
} from "../core/schemas.ts";
import type { DecisionRecord, GoodwillDebit, SessionRecord, ThreadMessage } from "./store.ts";

// Row <-> record mappers shared by the sqlite and D1 adapters, so the D1
// adapter (not exercised by CI) cannot drift from the tested sqlite mapping.

export type SqlValue = string | number | null;

export interface CharterColumns {
  session_id: string;
  id: string;
  project: string;
  client: string;
  currency: string;
  source_text: string;
  hourly_rate: number;
  rate_card_items: string;
  goodwill_hours_per_month: number;
  goodwill_per_item_cap_hours: number;
  goodwill_auto_reply: number;
  boundary_confirmed: number;
  voice_style_notes: string;
  voice_sample: string;
}

export interface ClauseRow {
  session_id?: string;
  ordinal: number;
  id: string;
  kind: string;
  text: string;
  source_quote: string | null;
  origin: string;
  verified: number;
}

export function charterToColumns(sessionId: string, charter: Charter): CharterColumns {
  return {
    session_id: sessionId,
    id: charter.id,
    project: charter.project,
    client: charter.client,
    currency: charter.currency,
    source_text: charter.sourceText,
    hourly_rate: charter.rateCard.hourlyRate,
    rate_card_items: JSON.stringify(charter.rateCard.items),
    goodwill_hours_per_month: charter.goodwill.hoursPerMonth,
    goodwill_per_item_cap_hours: charter.goodwill.perItemCapHours,
    goodwill_auto_reply: charter.goodwill.autoReply ? 1 : 0,
    boundary_confirmed: charter.boundaryConfirmed ? 1 : 0,
    voice_style_notes: charter.voice.styleNotes,
    voice_sample: charter.voice.sample,
  };
}

export const CHARTER_INSERT_SQL = `INSERT INTO charters (
  session_id, id, project, client, currency, source_text, hourly_rate,
  rate_card_items, goodwill_hours_per_month, goodwill_per_item_cap_hours,
  goodwill_auto_reply, boundary_confirmed, voice_style_notes, voice_sample
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

export const CHARTER_UPDATE_SQL = `UPDATE charters SET
  id = ?, project = ?, client = ?, currency = ?, source_text = ?, hourly_rate = ?,
  rate_card_items = ?, goodwill_hours_per_month = ?, goodwill_per_item_cap_hours = ?,
  goodwill_auto_reply = ?, boundary_confirmed = ?, voice_style_notes = ?, voice_sample = ?
  WHERE session_id = ?`;

export function charterInsertValues(sessionId: string, charter: Charter): SqlValue[] {
  const c = charterToColumns(sessionId, charter);
  return [
    c.session_id,
    c.id,
    c.project,
    c.client,
    c.currency,
    c.source_text,
    c.hourly_rate,
    c.rate_card_items,
    c.goodwill_hours_per_month,
    c.goodwill_per_item_cap_hours,
    c.goodwill_auto_reply,
    c.boundary_confirmed,
    c.voice_style_notes,
    c.voice_sample,
  ];
}

export function charterUpdateValues(sessionId: string, charter: Charter): SqlValue[] {
  const values = charterInsertValues(sessionId, charter);
  return [...values.slice(1), sessionId];
}

export const CLAUSE_INSERT_SQL =
  "INSERT INTO clauses (session_id, ordinal, id, kind, text, source_quote, origin, verified) " +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?)";

export function clauseInsertValues(sessionId: string, clause: Clause, ordinal: number): SqlValue[] {
  return [
    sessionId,
    ordinal,
    clause.id,
    clause.kind,
    clause.text,
    clause.sourceQuote,
    clause.origin,
    clause.verified ? 1 : 0,
  ];
}

export function rowToCharter(row: Record<string, unknown>, clauseRows: ClauseRow[]): Charter {
  return CharterSchema.parse({
    id: String(row.id),
    project: String(row.project),
    client: String(row.client),
    currency: String(row.currency),
    sourceText: String(row.source_text),
    clauses: clauseRows.map((clause) => ({
      id: clause.id,
      kind: clause.kind,
      text: clause.text,
      sourceQuote: clause.source_quote,
      origin: clause.origin,
      verified: clause.verified !== 0,
    })),
    rateCard: {
      hourlyRate: Number(row.hourly_rate),
      items: JSON.parse(String(row.rate_card_items)) as unknown,
    },
    goodwill: {
      hoursPerMonth: Number(row.goodwill_hours_per_month),
      perItemCapHours: Number(row.goodwill_per_item_cap_hours),
      autoReply: Number(row.goodwill_auto_reply) !== 0,
    },
    voice: {
      styleNotes: String(row.voice_style_notes),
      sample: String(row.voice_sample),
    },
    boundaryConfirmed: Number(row.boundary_confirmed) !== 0,
  });
}

export function rowToSession(row: Record<string, unknown>): SessionRecord {
  return {
    id: String(row.id),
    createdAt: String(row.created_at),
    simNow: String(row.sim_now),
  };
}

export function rowToMessage(row: Record<string, unknown>): ThreadMessage {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    role: String(row.role),
    text: String(row.text),
    simAt: String(row.sim_at),
  };
}

export function askToValues(sessionId: string, ask: Ask): SqlValue[] {
  return [sessionId, ask.id, ask.status, ask.decision?.action ?? null, JSON.stringify(ask)];
}

export function rowToAsk(row: Record<string, unknown>): Ask {
  return AskSchema.parse(JSON.parse(String(row.record_json)) as unknown);
}

export function rowToDecision(row: Record<string, unknown>): DecisionRecord {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    askId: row.ask_id == null ? null : String(row.ask_id),
    rule: String(row.rule) as DecisionRule,
    action: String(row.action) as DecisionAction,
    confidence: Number(row.confidence),
    at: String(row.at),
  };
}

export function rowToGoodwillDebit(row: Record<string, unknown>): GoodwillDebit {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    askId: row.ask_id == null ? null : String(row.ask_id),
    hours: Number(row.hours),
    month: String(row.month),
    at: String(row.at),
  };
}

export function monthOf(at: string): string {
  return at.slice(0, 7);
}
