import type { Ask, Charter, DecisionAction, DecisionRule } from "../core/schemas.ts";

// One Store interface, three adapters (D1 in production, node:sqlite in Node,
// in-memory in tests). Implementations never decide anything: they persist
// records and carry out debits whose budget check the store owns atomically.

export interface SessionRecord {
  id: string;
  createdAt: string;
  simNow: string;
}

export interface ThreadMessage {
  id: string;
  sessionId: string;
  role: string;
  text: string;
  simAt: string;
}

export interface DecisionRecord {
  id: string;
  sessionId: string;
  askId: string | null;
  rule: DecisionRule;
  action: DecisionAction;
  confidence: number;
  at: string;
}

export interface GoodwillDebit {
  id: string;
  sessionId: string;
  askId: string | null;
  hours: number;
  month: string;
  at: string;
}

export interface CreateSessionInput {
  id: string;
  seed: Charter;
  createdAt: string;
  simNow: string;
}

export interface AppendMessageInput {
  id: string;
  sessionId: string;
  role: string;
  text: string;
  simAt: string;
}

export interface AppendDecisionInput {
  id: string;
  sessionId: string;
  askId: string | null;
  rule: DecisionRule;
  action: DecisionAction;
  confidence: number;
  at: string;
}

export interface TryDebitGoodwillInput {
  id: string;
  sessionId: string;
  askId: string | null;
  hours: number;
  at: string;
}

export interface Store {
  createSession(input: CreateSessionInput): Promise<SessionRecord>;
  getSession(id: string): Promise<SessionRecord | null>;
  getCharter(sessionId: string): Promise<Charter | null>;
  updateCharter(sessionId: string, charter: Charter): Promise<void>;
  // Same id and createdAt preserved; messages, asks, decisions and goodwill
  // rows are cleared, the charter is re-seeded and the sim clock is set.
  resetSession(sessionId: string, seed: Charter, simNow: string): Promise<void>;
  setSimNow(sessionId: string, simNow: string): Promise<void>;

  appendMessage(input: AppendMessageInput): Promise<ThreadMessage>;
  listMessages(sessionId: string): Promise<ThreadMessage[]>;

  saveAsk(sessionId: string, ask: Ask): Promise<Ask>;
  getAsk(sessionId: string, id: string): Promise<Ask | null>;
  listAsks(sessionId: string): Promise<Ask[]>;

  // Append-only: deliberately no update or delete for decisions.
  appendDecision(input: AppendDecisionInput): Promise<string>;
  listDecisions(sessionId: string): Promise<DecisionRecord[]>;

  // Atomically inserts a debit only when it fits this month's budget. The
  // balance derived from goodwill_ledger rows can therefore never go negative.
  tryDebitGoodwill(input: TryDebitGoodwillInput): Promise<boolean>;
  goodwillGiven(sessionId: string, month: string): Promise<number>;
  listGoodwillDebits(sessionId: string): Promise<GoodwillDebit[]>;

  // Daily model-call counter (PRD F17), global across sessions. `day` is a
  // UTC `YYYY-MM-DD` key; addModelCalls returns the new total for that day.
  getModelCalls(day: string): Promise<number>;
  addModelCalls(day: string, n: number): Promise<number>;

  // Global across sessions (PRD F17).
  getModelCache(key: string): Promise<unknown | null>;
  setModelCache(key: string, response: unknown, createdAt: string): Promise<void>;

  close(): Promise<void>;
}
