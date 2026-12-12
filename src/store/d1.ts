import type { Ask, Charter } from "../core/schemas.ts";
import {
  askToValues,
  CHARTER_INSERT_SQL,
  CHARTER_UPDATE_SQL,
  CLAUSE_INSERT_SQL,
  type ClauseRow,
  charterInsertValues,
  charterUpdateValues,
  clauseInsertValues,
  monthOf,
  rowToAsk,
  rowToCharter,
  rowToDecision,
  rowToGoodwillDebit,
  rowToMessage,
  rowToSession,
} from "./mapping.ts";
import type {
  AppendDecisionInput,
  AppendMessageInput,
  CreateSessionInput,
  DecisionRecord,
  GoodwillDebit,
  SessionRecord,
  Store,
  ThreadMessage,
  TryDebitGoodwillInput,
} from "./store.ts";

// Minimal structural slice of the D1 API this adapter uses. Declaring it here
// (instead of importing @cloudflare/workers-types) keeps the Node typecheck,
// which also covers src/store, free of platform types.
export interface D1RunResultLike {
  success?: boolean;
  meta?: { changes?: number };
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  run(): Promise<D1RunResultLike>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch?<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]>;
}

function threadIdFor(sessionId: string): string {
  return `thread:${sessionId}`;
}

export class D1Store implements Store {
  private readonly db: D1DatabaseLike;

  constructor(db: D1DatabaseLike) {
    this.db = db;
  }

  private stmt(query: string, values: unknown[]): D1PreparedStatementLike {
    return this.db.prepare(query).bind(...values);
  }

  private async runBatch(statements: D1PreparedStatementLike[]): Promise<void> {
    if (this.db.batch) {
      await this.db.batch(statements);
      return;
    }
    for (const statement of statements) {
      await statement.run();
    }
  }

  private charterStatements(sessionId: string, charter: Charter): D1PreparedStatementLike[] {
    return [
      this.stmt(CHARTER_INSERT_SQL, charterInsertValues(sessionId, charter)),
      ...charter.clauses.map((clause, ordinal) =>
        this.stmt(CLAUSE_INSERT_SQL, clauseInsertValues(sessionId, clause, ordinal)),
      ),
    ];
  }

  async createSession(input: CreateSessionInput): Promise<SessionRecord> {
    await this.runBatch([
      this.stmt("INSERT INTO sessions (id, created_at, sim_now) VALUES (?, ?, ?)", [
        input.id,
        input.createdAt,
        input.simNow,
      ]),
      ...this.charterStatements(input.id, input.seed),
      this.stmt("INSERT INTO threads (id, session_id, created_at) VALUES (?, ?, ?)", [
        threadIdFor(input.id),
        input.id,
        input.createdAt,
      ]),
    ]);
    return { id: input.id, createdAt: input.createdAt, simNow: input.simNow };
  }

  async getSession(id: string): Promise<SessionRecord | null> {
    const row = await this.stmt("SELECT * FROM sessions WHERE id = ?", [id]).first();
    return row ? rowToSession(row as Record<string, unknown>) : null;
  }

  async getCharter(sessionId: string): Promise<Charter | null> {
    const row = await this.stmt("SELECT * FROM charters WHERE session_id = ?", [sessionId]).first();
    if (!row) return null;
    const result = await this.stmt(
      "SELECT * FROM clauses WHERE session_id = ? ORDER BY ordinal ASC",
      [sessionId],
    ).all<ClauseRow>();
    return rowToCharter(row as Record<string, unknown>, result.results);
  }

  async updateCharter(sessionId: string, charter: Charter): Promise<void> {
    const result = await this.stmt(
      CHARTER_UPDATE_SQL,
      charterUpdateValues(sessionId, charter),
    ).run();
    if ((result.meta?.changes ?? 0) === 0) return;
    await this.runBatch([
      this.stmt("DELETE FROM clauses WHERE session_id = ?", [sessionId]),
      ...charter.clauses.map((clause, ordinal) =>
        this.stmt(CLAUSE_INSERT_SQL, clauseInsertValues(sessionId, clause, ordinal)),
      ),
    ]);
  }

  async resetSession(sessionId: string, seed: Charter, simNow: string): Promise<void> {
    const result = await this.stmt("UPDATE sessions SET sim_now = ? WHERE id = ?", [
      simNow,
      sessionId,
    ]).run();
    if ((result.meta?.changes ?? 0) === 0) return;
    await this.runBatch([
      this.stmt("DELETE FROM messages WHERE session_id = ?", [sessionId]),
      this.stmt("DELETE FROM asks WHERE session_id = ?", [sessionId]),
      this.stmt("DELETE FROM decisions WHERE session_id = ?", [sessionId]),
      this.stmt("DELETE FROM goodwill_ledger WHERE session_id = ?", [sessionId]),
      this.stmt("DELETE FROM clauses WHERE session_id = ?", [sessionId]),
      this.stmt("DELETE FROM charters WHERE session_id = ?", [sessionId]),
      ...this.charterStatements(sessionId, seed),
    ]);
  }

  async setSimNow(sessionId: string, simNow: string): Promise<void> {
    await this.stmt("UPDATE sessions SET sim_now = ? WHERE id = ?", [simNow, sessionId]).run();
  }

  async appendMessage(input: AppendMessageInput): Promise<ThreadMessage> {
    // Thread row first so the messages.thread_id reference resolves.
    await this.stmt(
      "INSERT INTO threads (id, session_id, created_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(session_id) DO NOTHING",
      [threadIdFor(input.sessionId), input.sessionId, input.simAt],
    ).run();
    await this.stmt(
      "INSERT INTO messages (id, thread_id, session_id, role, text, sim_at, ordinal) " +
        "VALUES (?, ?, ?, ?, ?, ?, " +
        "(SELECT COALESCE(MAX(ordinal), -1) + 1 FROM messages WHERE session_id = ?))",
      [
        input.id,
        threadIdFor(input.sessionId),
        input.sessionId,
        input.role,
        input.text,
        input.simAt,
        input.sessionId,
      ],
    ).run();
    return {
      id: input.id,
      sessionId: input.sessionId,
      role: input.role,
      text: input.text,
      simAt: input.simAt,
    };
  }

  async listMessages(sessionId: string): Promise<ThreadMessage[]> {
    const result = await this.stmt(
      "SELECT * FROM messages WHERE session_id = ? ORDER BY ordinal ASC",
      [sessionId],
    ).all();
    return result.results.map((row) => rowToMessage(row as Record<string, unknown>));
  }

  async saveAsk(sessionId: string, ask: Ask): Promise<Ask> {
    await this.stmt(
      "INSERT INTO asks (session_id, id, status, action, record_json) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(session_id, id) DO UPDATE SET " +
        "status = excluded.status, action = excluded.action, record_json = excluded.record_json",
      askToValues(sessionId, ask),
    ).run();
    return structuredClone(ask);
  }

  async getAsk(sessionId: string, id: string): Promise<Ask | null> {
    const row = await this.stmt("SELECT * FROM asks WHERE session_id = ? AND id = ?", [
      sessionId,
      id,
    ]).first();
    return row ? rowToAsk(row as Record<string, unknown>) : null;
  }

  async listAsks(sessionId: string): Promise<Ask[]> {
    const result = await this.stmt("SELECT * FROM asks WHERE session_id = ? ORDER BY rowid ASC", [
      sessionId,
    ]).all();
    return result.results.map((row) => rowToAsk(row as Record<string, unknown>));
  }

  async appendDecision(input: AppendDecisionInput): Promise<string> {
    await this.stmt(
      "INSERT INTO decisions (id, session_id, ask_id, rule, action, confidence, at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
      [
        input.id,
        input.sessionId,
        input.askId,
        input.rule,
        input.action,
        input.confidence,
        input.at,
      ],
    ).run();
    return input.id;
  }

  async listDecisions(sessionId: string): Promise<DecisionRecord[]> {
    const result = await this.stmt(
      "SELECT * FROM decisions WHERE session_id = ? ORDER BY rowid ASC",
      [sessionId],
    ).all();
    return result.results.map((row) => rowToDecision(row as Record<string, unknown>));
  }

  async tryDebitGoodwill(input: TryDebitGoodwillInput): Promise<boolean> {
    const month = monthOf(input.at);
    const result = await this.stmt(
      "INSERT INTO goodwill_ledger (id, session_id, ask_id, hours, month, at) " +
        "SELECT ?, ?, ?, ?, ?, ? " +
        "WHERE EXISTS (SELECT 1 FROM charters WHERE session_id = ?) " +
        "AND ? >= 0 " +
        "AND (SELECT COALESCE(SUM(hours), 0) FROM goodwill_ledger WHERE session_id = ? AND month = ?) + ? " +
        "<= (SELECT goodwill_hours_per_month FROM charters WHERE session_id = ?)",
      [
        input.id,
        input.sessionId,
        input.askId,
        input.hours,
        month,
        input.at,
        input.sessionId,
        input.hours,
        input.sessionId,
        month,
        input.hours,
        input.sessionId,
      ],
    ).run();
    return (result.meta?.changes ?? 0) === 1;
  }

  async goodwillGiven(sessionId: string, month: string): Promise<number> {
    const row = await this.stmt(
      "SELECT COALESCE(SUM(hours), 0) AS total FROM goodwill_ledger WHERE session_id = ? AND month = ?",
      [sessionId, month],
    ).first<{ total: number }>();
    return row ? Number(row.total) : 0;
  }

  async listGoodwillDebits(sessionId: string): Promise<GoodwillDebit[]> {
    const result = await this.stmt(
      "SELECT * FROM goodwill_ledger WHERE session_id = ? ORDER BY rowid ASC",
      [sessionId],
    ).all();
    return result.results.map((row) => rowToGoodwillDebit(row as Record<string, unknown>));
  }

  async getModelCalls(day: string): Promise<number> {
    const row = await this.stmt("SELECT calls FROM model_calls WHERE day = ?", [day]).first<{
      calls: number;
    }>();
    return row ? Number(row.calls) : 0;
  }

  async addModelCalls(day: string, n: number): Promise<number> {
    // run() first so the upsert is guaranteed to execute (D1 write results
    // are empty), then read the total back with a plain SELECT.
    await this.stmt(
      "INSERT INTO model_calls (day, calls) VALUES (?, ?) " +
        "ON CONFLICT(day) DO UPDATE SET calls = calls + excluded.calls",
      [day, n],
    ).run();
    return this.getModelCalls(day);
  }

  async getModelCache(key: string): Promise<unknown | null> {
    const row = await this.stmt("SELECT response FROM model_cache WHERE key = ?", [key]).first<{
      response: string;
    }>();
    return row ? (JSON.parse(row.response) as unknown) : null;
  }

  async setModelCache(key: string, response: unknown, createdAt: string): Promise<void> {
    await this.stmt(
      "INSERT INTO model_cache (key, response, created_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(key) DO UPDATE SET response = excluded.response, created_at = excluded.created_at",
      [key, JSON.stringify(response), createdAt],
    ).run();
  }

  async close(): Promise<void> {}
}
