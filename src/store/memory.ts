import type { Ask, Charter } from "../core/schemas.ts";
import { monthOf } from "./mapping.ts";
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

type SessionState = {
  session: SessionRecord;
  charter: Charter;
  messages: ThreadMessage[];
  asks: Map<string, Ask>;
  decisions: DecisionRecord[];
  goodwill: GoodwillDebit[];
};

export class MemoryStore implements Store {
  private readonly sessions = new Map<string, SessionState>();
  private readonly modelCache = new Map<string, { response: unknown; createdAt: string }>();
  private readonly modelCalls = new Map<string, number>();

  async createSession(input: CreateSessionInput): Promise<SessionRecord> {
    const session: SessionRecord = {
      id: input.id,
      createdAt: input.createdAt,
      simNow: input.simNow,
    };
    this.sessions.set(input.id, {
      session: structuredClone(session),
      charter: structuredClone(input.seed),
      messages: [],
      asks: new Map(),
      decisions: [],
      goodwill: [],
    });
    return structuredClone(session);
  }

  async getSession(id: string): Promise<SessionRecord | null> {
    const state = this.sessions.get(id);
    return state ? structuredClone(state.session) : null;
  }

  async getCharter(sessionId: string): Promise<Charter | null> {
    const state = this.sessions.get(sessionId);
    return state ? structuredClone(state.charter) : null;
  }

  async updateCharter(sessionId: string, charter: Charter): Promise<void> {
    const state = this.sessions.get(sessionId);
    if (!state) return;
    state.charter = structuredClone(charter);
  }

  async resetSession(sessionId: string, seed: Charter, simNow: string): Promise<void> {
    const state = this.sessions.get(sessionId);
    if (!state) return;
    state.session = { ...state.session, simNow };
    state.charter = structuredClone(seed);
    state.messages = [];
    state.asks = new Map();
    state.decisions = [];
    state.goodwill = [];
  }

  async setSimNow(sessionId: string, simNow: string): Promise<void> {
    const state = this.sessions.get(sessionId);
    if (!state) return;
    state.session = { ...state.session, simNow };
  }

  async appendMessage(input: AppendMessageInput): Promise<ThreadMessage> {
    const state = this.sessions.get(input.sessionId);
    const message: ThreadMessage = {
      id: input.id,
      sessionId: input.sessionId,
      role: input.role,
      text: input.text,
      simAt: input.simAt,
    };
    state?.messages.push(structuredClone(message));
    return structuredClone(message);
  }

  async listMessages(sessionId: string): Promise<ThreadMessage[]> {
    const state = this.sessions.get(sessionId);
    return state ? structuredClone(state.messages) : [];
  }

  async saveAsk(sessionId: string, ask: Ask): Promise<Ask> {
    const state = this.sessions.get(sessionId);
    state?.asks.set(ask.id, structuredClone(ask));
    return structuredClone(ask);
  }

  async getAsk(sessionId: string, id: string): Promise<Ask | null> {
    const ask = this.sessions.get(sessionId)?.asks.get(id);
    return ask ? structuredClone(ask) : null;
  }

  async listAsks(sessionId: string): Promise<Ask[]> {
    const state = this.sessions.get(sessionId);
    return state ? structuredClone([...state.asks.values()]) : [];
  }

  async appendDecision(input: AppendDecisionInput): Promise<string> {
    const state = this.sessions.get(input.sessionId);
    state?.decisions.push({
      id: input.id,
      sessionId: input.sessionId,
      askId: input.askId,
      rule: input.rule,
      action: input.action,
      confidence: input.confidence,
      at: input.at,
    });
    return input.id;
  }

  async listDecisions(sessionId: string): Promise<DecisionRecord[]> {
    const state = this.sessions.get(sessionId);
    return state ? structuredClone(state.decisions) : [];
  }

  async tryDebitGoodwill(input: TryDebitGoodwillInput): Promise<boolean> {
    // No await between the balance check and the insert: this runs to
    // completion on the event loop, so the debit is atomic.
    const state = this.sessions.get(input.sessionId);
    if (!state || input.hours < 0) return false;
    const month = monthOf(input.at);
    const given = state.goodwill
      .filter((row) => row.month === month)
      .reduce((sum, row) => sum + row.hours, 0);
    if (given + input.hours > state.charter.goodwill.hoursPerMonth) return false;
    state.goodwill.push({
      id: input.id,
      sessionId: input.sessionId,
      askId: input.askId,
      hours: input.hours,
      month,
      at: input.at,
    });
    return true;
  }

  async goodwillGiven(sessionId: string, month: string): Promise<number> {
    const state = this.sessions.get(sessionId);
    if (!state) return 0;
    return state.goodwill
      .filter((row) => row.month === month)
      .reduce((sum, row) => sum + row.hours, 0);
  }

  async listGoodwillDebits(sessionId: string): Promise<GoodwillDebit[]> {
    const state = this.sessions.get(sessionId);
    return state ? structuredClone(state.goodwill) : [];
  }

  async getModelCalls(day: string): Promise<number> {
    return this.modelCalls.get(day) ?? 0;
  }

  async addModelCalls(day: string, n: number): Promise<number> {
    const total = (this.modelCalls.get(day) ?? 0) + n;
    this.modelCalls.set(day, total);
    return total;
  }

  async getModelCache(key: string): Promise<unknown | null> {
    const entry = this.modelCache.get(key);
    return entry ? structuredClone(entry.response) : null;
  }

  async setModelCache(key: string, response: unknown, createdAt: string): Promise<void> {
    this.modelCache.set(key, { response: structuredClone(response), createdAt });
  }

  async close(): Promise<void> {}
}
