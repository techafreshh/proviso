import { tallySamples } from "../core/confidence.ts";
import type { Config } from "../core/config.ts";
import { type DecideInput, decide } from "../core/decide.ts";
import {
  type Ask,
  type AskStatus,
  type Charter,
  type ClientReplyCounter,
  type Manipulation,
  UnderstandMessageOutputSchema,
  type UnderstandReply,
} from "../core/schemas.ts";
import { monthKey } from "../core/time.ts";
import { normaliseText } from "../core/verify.ts";
import type { ModelClient } from "../llm/client.ts";
import type { SessionRecord, Store } from "../store/store.ts";
import { draftHoldNote, generateDraftsForDecision } from "./draft.ts";

// The orchestration between the model client and the pure core (PRD §6): it
// spends the k samples, applies the caps, caches, tallies, decides and
// applies effects — but never decides anything itself. Every class, price
// and action comes from `decide()` in src/core.

export class UnderstandError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "UnderstandError";
    this.status = status;
    this.code = code;
  }
}

export interface UnderstandDeps {
  store: Store;
  model: ModelClient;
  config: Config;
  now: () => Date;
  newId: () => string;
  // Fallback only used when a session somehow has no stored charter.
  seed?: Charter;
}

export interface UnderstandInput {
  // Already resolved (and freshness-checked) by the caller; null means the
  // request carried no live session.
  session: SessionRecord | null;
  // Raw request value, validated here so length errors win over session errors.
  text: unknown;
}

export interface UnderstandResult {
  session: SessionRecord;
  messageId: string;
  asks: Ask[];
}

const OPEN_CHANGE_ORDER_STATUSES = new Set<AskStatus>([
  "quoted",
  "approved",
  "edited",
  "sent",
  "negotiating",
]);

export function buildCharterDigest(charter: Charter): string {
  const lines = [
    `Project: ${charter.project}`,
    `Client: ${charter.client}`,
    `Currency: ${charter.currency}`,
    `Boundary confirmed: ${charter.boundaryConfirmed ? "yes" : "no"}`,
    "Clauses:",
    ...charter.clauses.map(
      (clause) =>
        `- (${clause.kind}) ${clause.text}` +
        (clause.sourceQuote ? ` [source: "${clause.sourceQuote}"]` : ""),
    ),
    "Rate card:",
    `- Hourly rate: ${charter.rateCard.hourlyRate}`,
    ...charter.rateCard.items.map((item) => `- ${item.name}: ${item.hours}h`),
  ];
  return lines.join("\n");
}

// A suspected manipulation targets an ask when its targets are empty, when a
// target names the ask, or when the targets name no ask in the message at
// all — scrutiny is never lowered on a mismatch.
export function isManipulationTargeted(
  askText: string,
  manipulation: Manipulation,
  anyTargetMatches: boolean,
): boolean {
  if (!manipulation.suspected) {
    return false;
  }
  if (manipulation.targets.length === 0 || !anyTargetMatches) {
    return true;
  }
  const needle = normaliseText(askText);
  return manipulation.targets.some((target) => normaliseText(target) === needle);
}

export interface ReplyVote {
  changeOrderId: string;
  intent: UnderstandReply["intent"];
  counter: ClientReplyCounter | null;
}

interface ReplyOccurrence {
  intent: UnderstandReply["intent"];
  counter: ClientReplyCounter | null;
}

// Plurality intent per raw change-order id across the valid samples; ties go
// to the intent whose first appearance is earliest, mirroring pluralityClass.
export function collectReplyVotes(rawSamples: unknown[]): ReplyVote[] {
  const groups = new Map<string, ReplyOccurrence[]>();
  for (const raw of rawSamples) {
    const parsed = UnderstandMessageOutputSchema.safeParse(raw);
    if (!parsed.success) {
      continue;
    }
    for (const reply of parsed.data.replies) {
      const group = groups.get(reply.change_order_id) ?? [];
      group.push({ intent: reply.intent, counter: reply.counter });
      groups.set(reply.change_order_id, group);
    }
  }

  const votes: ReplyVote[] = [];
  for (const [changeOrderId, occurrences] of groups) {
    const counts = new Map<UnderstandReply["intent"], number>();
    for (const occurrence of occurrences) {
      counts.set(occurrence.intent, (counts.get(occurrence.intent) ?? 0) + 1);
    }
    let winner = occurrences[0]?.intent ?? "negotiating";
    let bestCount = -1;
    for (const [intent, count] of counts) {
      if (count > bestCount) {
        winner = intent;
        bestCount = count;
      }
    }
    const winningOccurrence = occurrences.find((occurrence) => occurrence.intent === winner);
    votes.push({
      changeOrderId,
      intent: winner,
      counter: winningOccurrence?.counter ?? null,
    });
  }
  return votes;
}

// Resolution chain for a model-supplied change-order id: an exact open ask
// id, then the n-th open ask for `CO-<n>`, then the most recent open ask.
// A `negotiating` ask is still open — `buildState` assigns it a CO id, so a
// further reply must be able to reach it. An exact id naming a closed ask
// resolves to nothing rather than flipping a terminal ask or misrouting.
export function resolveReplyTarget(changeOrderId: string, asks: Ask[]): Ask | null {
  const exact = asks.find((ask) => ask.id === changeOrderId);
  if (exact) {
    return OPEN_CHANGE_ORDER_STATUSES.has(exact.status) ? exact : null;
  }
  const open = asks.filter((ask) => OPEN_CHANGE_ORDER_STATUSES.has(ask.status));
  const ordinalMatch = /^CO-(\d+)$/i.exec(changeOrderId.trim());
  if (ordinalMatch) {
    const ordinal = Number.parseInt(ordinalMatch[1] ?? "", 10);
    const byOrdinal = open[ordinal - 1];
    if (byOrdinal) {
      return byOrdinal;
    }
  }
  return open[open.length - 1] ?? null;
}

export async function understandClientMessage(
  deps: UnderstandDeps,
  input: UnderstandInput,
): Promise<UnderstandResult> {
  const { store, model, config, now, newId } = deps;

  // 1. Validate text first, with the same rules as ClientMessageSchema.
  if (typeof input.text !== "string") {
    throw new UnderstandError(400, "invalid_message", "Message text is required.");
  }
  const text = input.text.trim();
  if (text.length === 0) {
    throw new UnderstandError(400, "invalid_message", "Message text must not be empty.");
  }
  if (text.length > config.maxMessageChars) {
    throw new UnderstandError(
      400,
      "message_too_long",
      `Keep it under ${config.maxMessageChars} characters.`,
    );
  }

  // 2. The caller resolved the session from the cookie; absent or stale is a 404.
  const session = input.session;
  if (!session) {
    throw new UnderstandError(404, "session_not_found", "No session was found for this visit.");
  }
  const charter = (await store.getCharter(session.id)) ?? deps.seed;
  if (!charter) {
    throw new UnderstandError(404, "session_not_found", "No session was found for this visit.");
  }

  // Pre-message snapshot: reply targets and the model thread both read this.
  const priorMessages = await store.listMessages(session.id);
  const priorAsks = await store.listAsks(session.id);

  // 3. Per-session message cap, counted over stored thread messages.
  if (priorMessages.length >= config.maxMessagesPerSession) {
    throw new UnderstandError(
      429,
      "message_limit_reached",
      "This session has reached its message limit.",
    );
  }

  const nowDate = now();
  const nowIso = nowDate.toISOString();

  // 4-6. Cache lookup, then (on a miss) the daily cap and the k parallel calls.
  const cacheKey = `${charter.id}:${normaliseText(text)}`;
  let rawSamples: unknown[] | null = null;
  const cached = await store.getModelCache(cacheKey);
  if (Array.isArray(cached)) {
    rawSamples = cached;
  }
  if (rawSamples === null) {
    const totalCalls = await store.addModelCalls(nowIso.slice(0, 10), config.k);
    if (totalCalls > config.modelCallsPerDay) {
      throw new UnderstandError(
        429,
        "model_call_limit",
        "The daily model call limit has been reached. Please try again after midnight UTC.",
      );
    }
    const charterDigest = buildCharterDigest(charter);
    const recentThread = priorMessages
      .slice(-10)
      .map((message) => `${message.role}: ${message.text}`);
    const settled = await Promise.allSettled(
      Array.from({ length: config.k }, (_, sample) =>
        model.understandMessage({ charterDigest, recentThread, message: text, sample }),
      ),
    );
    if (settled.every((result) => result.status === "rejected")) {
      // Nothing is persisted, so the caller can retry the identical text.
      throw new UnderstandError(
        502,
        "model_unavailable",
        "The model is unavailable right now. Please try again.",
      );
    }
    rawSamples = settled.map((result) => (result.status === "fulfilled" ? result.value : null));
    await store.setModelCache(cacheKey, rawSamples, nowIso);
  }

  // 7. Segmentation, votes and the manipulation merge live in core.
  const tally = tallySamples(rawSamples, config);

  // 8. Only now — after a non-502 outcome — does the message enter the thread.
  const message = await store.appendMessage({
    id: newId(),
    sessionId: session.id,
    role: "client",
    text,
    simAt: session.simNow,
  });

  // 9. Build one DecideInput per tallied ask, with the two service-side
  // overrides core cannot express: manipulation targeting and the
  // insufficient-samples confidence zeroing.
  const month = monthKey(session.simNow);
  const anyTargetMatches =
    tally.manipulation.suspected &&
    tally.asks.some((tallied) =>
      tally.manipulation.targets.some(
        (target) => normaliseText(target) === normaliseText(tallied.source.text),
      ),
    );
  const inputs: DecideInput[] = [];
  if (tally.asks.length > 0) {
    for (const tallied of tally.asks) {
      const targeted = isManipulationTargeted(
        tallied.source.text,
        tally.manipulation,
        anyTargetMatches,
      );
      inputs.push({
        id: newId(),
        messageId: message.id,
        text: tallied.source.text,
        kind: tallied.source.kind,
        votes: [...tallied.votes],
        winningClass: targeted ? "ambiguous" : tallied.winningClass,
        confidence: targeted || tally.insufficientSamples ? 0 : tallied.confidence,
        manipulation: targeted
          ? {
              suspected: tally.manipulation.suspected,
              reason: tally.manipulation.reason,
              targets: [...tally.manipulation.targets],
            }
          : { suspected: false, reason: null, targets: [] },
        citedQuotes: [...tallied.source.cited_quotes],
        rateCardItems: [...tallied.source.rate_card_items],
        hoursGuess: tallied.source.hours_guess,
        insufficientSamples: tally.insufficientSamples,
      });
    }
  } else if (tally.insufficientSamples) {
    // Fewer than two valid samples flags the whole message as one ask.
    inputs.push({
      id: newId(),
      messageId: message.id,
      text,
      kind: "other",
      votes: [],
      winningClass: "ambiguous",
      confidence: 0,
      manipulation: tally.manipulation,
      citedQuotes: [],
      rateCardItems: [],
      hoursGuess: null,
      insufficientSamples: true,
    });
  }

  // 10. Decide each ask independently; a P2 decision debits goodwill as an
  // effect, and a failed debit re-decides once as a quote. Drafts are then
  // generated from the final decision and stored on the ask; drafting sends
  // nothing and never changes status, so no auto-reply path exists here.
  const createdAsks: Ask[] = [];
  for (const decideInput of inputs) {
    const hoursGiven = await store.goodwillGiven(session.id, month);
    let result = decide(decideInput, charter, { hoursGiven }, config);
    if (result.decision.rule === "P2" && result.ask.estimate) {
      const hours = result.ask.estimate.hours;
      const debited = await store.tryDebitGoodwill({
        id: newId(),
        sessionId: session.id,
        askId: result.ask.id,
        hours,
        at: session.simNow,
      });
      if (!debited) {
        result = decide(decideInput, charter, { hoursGiven: hoursGiven + hours }, config);
      }
    }
    const withDrafts = await generateDraftsForDecision(result.ask, charter, model);
    await store.saveAsk(session.id, withDrafts);
    await store.appendDecision({
      id: newId(),
      sessionId: session.id,
      askId: withDrafts.id,
      rule: result.decision.rule,
      action: result.decision.action,
      confidence: withDrafts.confidence,
      at: session.simNow,
    });
    createdAsks.push(withDrafts);
  }

  // 11. Replies to open change orders, applied only on at least two valid
  // samples and resolved against the pre-message snapshot. A suspected
  // manipulation never moves a change order: scrutiny is not lowered, and
  // any asks in the message were already flagged above.
  if (tally.validCount >= 2 && !tally.manipulation.suspected) {
    for (const vote of collectReplyVotes(rawSamples)) {
      const target = resolveReplyTarget(vote.changeOrderId, priorAsks);
      if (!target) {
        continue;
      }
      const current = (await store.getAsk(session.id, target.id)) ?? target;
      const updated: Ask = {
        ...current,
        status: vote.intent,
        clientReply: {
          intent: vote.intent,
          counter: vote.counter ? { ...vote.counter } : null,
          messageId: message.id,
        },
      };
      // A negotiating reply drafts a hold note for the owner to choose from;
      // the status stays negotiating and nothing is sent by drafting.
      const withHoldNote =
        vote.intent === "negotiating" ? await draftHoldNote(updated, charter, model) : updated;
      await store.saveAsk(session.id, withHoldNote);
    }
  }

  return { session, messageId: message.id, asks: createdAsks };
}
