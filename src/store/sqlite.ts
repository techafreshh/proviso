import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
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

const DEFAULT_INIT_SQL_URL = new URL("../../migrations/0001_init.sql", import.meta.url);

// Same DDL as migrations/0002_model_calls.sql, exec'd here so stores built
// with a custom initSql (or an older schema) still carry the counter table.
const MODEL_CALLS_DDL =
  "CREATE TABLE IF NOT EXISTS model_calls (day TEXT PRIMARY KEY, calls INTEGER NOT NULL)";

export interface SqliteStoreOptions {
  path?: string;
  initSql?: string;
}

function threadIdFor(sessionId: string): string {
  return `thread:${sessionId}`;
}

export class SqliteStore implements Store {
  private readonly db: DatabaseSync;

  constructor(path: string | SqliteStoreOptions = ":memory:", initSql?: string) {
    const options: SqliteStoreOptions = typeof path === "string" ? { path, initSql } : path;
    const schema = options.initSql ?? readFileSync(DEFAULT_INIT_SQL_URL, "utf8");
    this.db = new DatabaseSync(options.path ?? ":memory:");
    this.db.exec(schema);
    this.db.exec(MODEL_CALLS_DDL);
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Nothing to roll back if the transaction already ended.
      }
      throw error;
    }
  }

  private insertCharter(sessionId: string, charter: Charter): void {
    this.db.prepare(CHARTER_INSERT_SQL).run(...charterInsertValues(sessionId, charter));
    const insertClause = this.db.prepare(CLAUSE_INSERT_SQL);
    charter.clauses.forEach((clause, ordinal) => {
      insertClause.run(...clauseInsertValues(sessionId, clause, ordinal));
    });
  }

  private ensureThread(sessionId: string, createdAt: string): void {
    this.db
      .prepare(
        "INSERT INTO threads (id, session_id, created_at) VALUES (?, ?, ?) " +
          "ON CONFLICT(session_id) DO NOTHING",
      )
      .run(threadIdFor(sessionId), sessionId, createdAt);
  }

  async createSession(input: CreateSessionInput): Promise<SessionRecord> {
    this.transaction(() => {
      this.db
        .prepare("INSERT INTO sessions (id, created_at, sim_now) VALUES (?, ?, ?)")
        .run(input.id, input.createdAt, input.simNow);
      this.insertCharter(input.id, input.seed);
      this.ensureThread(input.id, input.createdAt);
    });
    return { id: input.id, createdAt: input.createdAt, simNow: input.simNow };
  }

  async getSession(id: string): Promise<SessionRecord | null> {
    const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
    return row ? rowToSession(row as Record<string, unknown>) : null;
  }

  async getCharter(sessionId: string): Promise<Charter | null> {
    const row = this.db.prepare("SELECT * FROM charters WHERE session_id = ?").get(sessionId);
    if (!row) return null;
    const clauses = this.db
      .prepare("SELECT * FROM clauses WHERE session_id = ? ORDER BY ordinal ASC")
      .all(sessionId) as unknown as ClauseRow[];
    return rowToCharter(row as Record<string, unknown>, clauses);
  }

  async updateCharter(sessionId: string, charter: Charter): Promise<void> {
    this.transaction(() => {
      const result = this.db
        .prepare(CHARTER_UPDATE_SQL)
        .run(...charterUpdateValues(sessionId, charter));
      if (result.changes === 0) return;
      this.db.prepare("DELETE FROM clauses WHERE session_id = ?").run(sessionId);
      const insertClause = this.db.prepare(CLAUSE_INSERT_SQL);
      charter.clauses.forEach((clause, ordinal) => {
        insertClause.run(...clauseInsertValues(sessionId, clause, ordinal));
      });
    });
  }

  async resetSession(sessionId: string, seed: Charter, simNow: string): Promise<void> {
    this.transaction(() => {
      const result = this.db
        .prepare("UPDATE sessions SET sim_now = ? WHERE id = ?")
        .run(simNow, sessionId);
      if (result.changes === 0) return;
      this.db.prepare("DELETE FROM messages WHERE session_id = ?").run(sessionId);
      this.db.prepare("DELETE FROM asks WHERE session_id = ?").run(sessionId);
      this.db.prepare("DELETE FROM decisions WHERE session_id = ?").run(sessionId);
      this.db.prepare("DELETE FROM goodwill_ledger WHERE session_id = ?").run(sessionId);
      this.db.prepare("DELETE FROM clauses WHERE session_id = ?").run(sessionId);
      this.db.prepare("DELETE FROM charters WHERE session_id = ?").run(sessionId);
      this.insertCharter(sessionId, seed);
      const session = this.db
        .prepare("SELECT created_at FROM sessions WHERE id = ?")
        .get(sessionId);
      this.ensureThread(
        sessionId,
        session ? String((session as Record<string, unknown>).created_at) : simNow,
      );
    });
  }

  async setSimNow(sessionId: string, simNow: string): Promise<void> {
    this.db.prepare("UPDATE sessions SET sim_now = ? WHERE id = ?").run(simNow, sessionId);
  }

  async appendMessage(input: AppendMessageInput): Promise<ThreadMessage> {
    this.transaction(() => {
      this.ensureThread(input.sessionId, input.simAt);
      this.db
        .prepare(
          "INSERT INTO messages (id, thread_id, session_id, role, text, sim_at, ordinal) " +
            "VALUES (?, ?, ?, ?, ?, ?, " +
            "(SELECT COALESCE(MAX(ordinal), -1) + 1 FROM messages WHERE session_id = ?))",
        )
        .run(
          input.id,
          threadIdFor(input.sessionId),
          input.sessionId,
          input.role,
          input.text,
          input.simAt,
          input.sessionId,
        );
    });
    return {
      id: input.id,
      sessionId: input.sessionId,
      role: input.role,
      text: input.text,
      simAt: input.simAt,
    };
  }

  async listMessages(sessionId: string): Promise<ThreadMessage[]> {
    const rows = this.db
      .prepare("SELECT * FROM messages WHERE session_id = ? ORDER BY ordinal ASC")
      .all(sessionId) as unknown as Record<string, unknown>[];
    return rows.map(rowToMessage);
  }

  async saveAsk(sessionId: string, ask: Ask): Promise<Ask> {
    this.db
      .prepare(
        "INSERT INTO asks (session_id, id, status, action, record_json) VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT(session_id, id) DO UPDATE SET " +
          "status = excluded.status, action = excluded.action, record_json = excluded.record_json",
      )
      .run(...askToValues(sessionId, ask));
    return structuredClone(ask);
  }

  async getAsk(sessionId: string, id: string): Promise<Ask | null> {
    const row = this.db
      .prepare("SELECT * FROM asks WHERE session_id = ? AND id = ?")
      .get(sessionId, id);
    return row ? rowToAsk(row as Record<string, unknown>) : null;
  }

  async listAsks(sessionId: string): Promise<Ask[]> {
    const rows = this.db
      .prepare("SELECT * FROM asks WHERE session_id = ? ORDER BY rowid ASC")
      .all(sessionId) as unknown as Record<string, unknown>[];
    return rows.map(rowToAsk);
  }

  async appendDecision(input: AppendDecisionInput): Promise<string> {
    this.db
      .prepare(
        "INSERT INTO decisions (id, session_id, ask_id, rule, action, confidence, at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        input.id,
        input.sessionId,
        input.askId,
        input.rule,
        input.action,
        input.confidence,
        input.at,
      );
    return input.id;
  }

  async listDecisions(sessionId: string): Promise<DecisionRecord[]> {
    const rows = this.db
      .prepare("SELECT * FROM decisions WHERE session_id = ? ORDER BY rowid ASC")
      .all(sessionId) as unknown as Record<string, unknown>[];
    return rows.map(rowToDecision);
  }

  async tryDebitGoodwill(input: TryDebitGoodwillInput): Promise<boolean> {
    const month = monthOf(input.at);
    const result = this.db
      .prepare(
        "INSERT INTO goodwill_ledger (id, session_id, ask_id, hours, month, at) " +
          "SELECT ?, ?, ?, ?, ?, ? " +
          "WHERE EXISTS (SELECT 1 FROM charters WHERE session_id = ?) " +
          "AND ? >= 0 " +
          "AND (SELECT COALESCE(SUM(hours), 0) FROM goodwill_ledger WHERE session_id = ? AND month = ?) + ? " +
          "<= (SELECT goodwill_hours_per_month FROM charters WHERE session_id = ?)",
      )
      .run(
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
      );
    return result.changes === 1;
  }

  async goodwillGiven(sessionId: string, month: string): Promise<number> {
    const row = this.db
      .prepare(
        "SELECT COALESCE(SUM(hours), 0) AS total FROM goodwill_ledger WHERE session_id = ? AND month = ?",
      )
      .get(sessionId, month) as Record<string, unknown> | undefined;
    return row ? Number(row.total) : 0;
  }

  async listGoodwillDebits(sessionId: string): Promise<GoodwillDebit[]> {
    const rows = this.db
      .prepare("SELECT * FROM goodwill_ledger WHERE session_id = ? ORDER BY rowid ASC")
      .all(sessionId) as unknown as Record<string, unknown>[];
    return rows.map(rowToGoodwillDebit);
  }

  async getModelCalls(day: string): Promise<number> {
    const row = this.db.prepare("SELECT calls FROM model_calls WHERE day = ?").get(day) as
      | Record<string, unknown>
      | undefined;
    return row ? Number(row.calls) : 0;
  }

  async addModelCalls(day: string, n: number): Promise<number> {
    const row = this.db
      .prepare(
        "INSERT INTO model_calls (day, calls) VALUES (?, ?) " +
          "ON CONFLICT(day) DO UPDATE SET calls = calls + excluded.calls RETURNING calls",
      )
      .get(day, n) as Record<string, unknown> | undefined;
    return row ? Number(row.calls) : this.getModelCalls(day);
  }

  async getModelCache(key: string): Promise<unknown | null> {
    const row = this.db.prepare("SELECT response FROM model_cache WHERE key = ?").get(key) as
      | Record<string, unknown>
      | undefined;
    return row ? (JSON.parse(String(row.response)) as unknown) : null;
  }

  async setModelCache(key: string, response: unknown, createdAt: string): Promise<void> {
    this.db
      .prepare(
        "INSERT INTO model_cache (key, response, created_at) VALUES (?, ?, ?) " +
          "ON CONFLICT(key) DO UPDATE SET response = excluded.response, created_at = excluded.created_at",
      )
      .run(key, JSON.stringify(response), createdAt);
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
