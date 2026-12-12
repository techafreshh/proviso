import type { Config } from "../core/config.ts";
import { MAX_MODEL_HOURS, priceEstimate } from "../core/price.ts";
import {
  type Ask,
  type Charter,
  CharterSchema,
  type DraftRecord,
  type Estimate,
  RateCardItemSchema,
} from "../core/schemas.ts";
import { advanceDays } from "../core/time.ts";
import { normaliseText } from "../core/verify.ts";
import type { ModelClient } from "../llm/client.ts";
import type { SessionRecord, Store } from "../store/store.ts";
import { applyGoodwillGive } from "./apply.ts";
import { draftForAsk, draftHoldNote, draftNudge } from "./draft.ts";

// Owner actions over the service layer (PRD §10): every path to the client
// except the automatic goodwill note passes through here, and only after
// the owner acts. This layer validates, persists and sends approved text;
// it never re-decides a class or a price — requote pricing is recomputed
// from the rate card by code, and goodwill is debited only in apply.ts.

export class OwnerActionError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "OwnerActionError";
    this.status = status;
    this.code = code;
  }
}

export interface OwnerDeps {
  store: Store;
  model: ModelClient;
  config: Config;
  now: () => Date;
  newId: () => string;
  // Fallback only used when a session somehow has no stored charter.
  seed?: Charter;
}

export interface OwnerActionResult {
  session: SessionRecord;
  ask?: Ask;
}

const APPROVABLE_STATUSES = new Set<Ask["status"]>([
  "quoted",
  "flagged",
  "negotiating",
  "approved",
  "edited",
]);

const MAX_EDIT_CHARS = 2000;

// Bounds on owner-supplied numbers. Without them a finite-but-huge value
// (e.g. 1e308) overflows price/date arithmetic to Infinity, which JSON
// stores as null and then fails schema validation on every later read,
// poisoning the session. Anything past these generous maxima is malformed
// input (400), never a stored record.
const MAX_ADVANCE_DAYS = 36_500;
const MAX_HOURLY_RATE = 10_000;
const MAX_RATE_CARD_ITEM_HOURS = 1_000;
const MAX_GOODWILL_HOURS = 1_000;

function invalidBody(message: string): OwnerActionError {
  return new OwnerActionError(400, "invalid_body", message);
}

function invalidState(message: string): OwnerActionError {
  return new OwnerActionError(409, "invalid_state", message);
}

function requireSession(session: SessionRecord | null): SessionRecord {
  if (!session) {
    throw new OwnerActionError(404, "session_not_found", "No session was found for this visit.");
  }
  return session;
}

async function charterFor(deps: OwnerDeps, sessionId: string): Promise<Charter> {
  const stored = await deps.store.getCharter(sessionId);
  if (stored) return stored;
  if (deps.seed) return deps.seed;
  throw new OwnerActionError(404, "session_not_found", "No session was found for this visit.");
}

async function askFor(deps: OwnerDeps, sessionId: string, askId: string): Promise<Ask> {
  const ask = await deps.store.getAsk(sessionId, askId);
  if (!ask) {
    throw new OwnerActionError(404, "ask_not_found", "No ask was found with that id.");
  }
  return ask;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

// A computed estimate that overflowed to a non-finite amount must never be
// persisted: it would serialise as null and poison every later read.
function assertFiniteEstimate(estimate: Estimate): void {
  const values = [
    estimate.hours,
    estimate.price,
    ...estimate.items.flatMap((item) => [item.hours, item.price]),
  ];
  if (values.some((value) => !Number.isFinite(value))) {
    throw invalidBody("The computed price is out of range.");
  }
}

function slugText(value: string): string {
  return normaliseText(value)
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function findRateCardItem(charter: Charter, name: string) {
  const needle = normaliseText(name);
  const byName = charter.rateCard.items.find((item) => normaliseText(item.name) === needle);
  if (byName) {
    return byName;
  }
  const slug = slugText(name);
  return charter.rateCard.items.find((item) => slugText(item.name) === slug);
}

function repricedEstimate(estimate: Estimate, charter: Charter): Estimate {
  const hourlyRate = charter.rateCard.hourlyRate;
  const items = estimate.items.map((item) => ({
    ...item,
    price: round2(item.hours * hourlyRate),
  }));
  return {
    items,
    hours: round2(items.reduce((sum, item) => sum + item.hours, 0)),
    price: round2(items.reduce((sum, item) => sum + item.price, 0)),
    basis: estimate.basis,
  };
}

function draftForStatus(ask: Ask): DraftRecord | undefined {
  const byType = (type: DraftRecord["type"]) => ask.drafts.find((draft) => draft.type === type);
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

async function sendDraft(deps: OwnerDeps, session: SessionRecord, text: string): Promise<void> {
  await deps.store.appendMessage({
    id: deps.newId(),
    sessionId: session.id,
    role: "owner",
    text,
    simAt: session.simNow,
  });
}

export async function approveAsk(
  deps: OwnerDeps,
  input: { session: SessionRecord | null; askId: string },
): Promise<OwnerActionResult> {
  const session = requireSession(input.session);
  const charter = await charterFor(deps, session.id);
  const ask = await askFor(deps, session.id, input.askId);

  // A sent ask carrying an untouched nudge draft is the one approval that
  // sends the nudge instead of a change order; consuming the draft keeps
  // the original sentAt while nudgedAt bars a second nudge.
  const nudgeDraft =
    ask.status === "sent" ? ask.drafts.find((draft) => draft.type === "nudge") : undefined;
  if (nudgeDraft) {
    await sendDraft(deps, session, nudgeDraft.text);
    const saved = await deps.store.saveAsk(session.id, {
      ...ask,
      drafts: ask.drafts.filter((draft) => draft.type !== "nudge"),
    });
    return { session, ask: saved };
  }

  if (!APPROVABLE_STATUSES.has(ask.status)) {
    throw invalidState("This ask can no longer be approved.");
  }
  let draft = draftForStatus(ask);
  let drafts = [...ask.drafts];
  if (!draft) {
    draft = await draftForAsk(
      ask,
      charter,
      deps.model,
      ask.status === "flagged" ? "clarifying_question" : "change_order",
    );
    drafts = [...drafts, draft];
  }
  await sendDraft(deps, session, draft.text);
  const saved = await deps.store.saveAsk(session.id, {
    ...ask,
    status: "sent",
    sentAt: session.simNow,
    drafts,
  });
  return { session, ask: saved };
}

export async function editAsk(
  deps: OwnerDeps,
  input: { session: SessionRecord | null; askId: string; text: unknown },
): Promise<OwnerActionResult> {
  if (typeof input.text !== "string" || input.text.trim().length === 0) {
    throw invalidBody("Edited text is required.");
  }
  if (input.text.length > MAX_EDIT_CHARS) {
    throw invalidBody(`Keep the edited draft under ${MAX_EDIT_CHARS} characters.`);
  }
  const text = input.text;
  const session = requireSession(input.session);
  const charter = await charterFor(deps, session.id);
  const ask = await askFor(deps, session.id, input.askId);

  const nudgeDraft =
    ask.status === "sent" ? ask.drafts.find((draft) => draft.type === "nudge") : undefined;
  if (!nudgeDraft && !APPROVABLE_STATUSES.has(ask.status)) {
    throw invalidState("This ask can no longer be edited.");
  }

  let draft = nudgeDraft ?? draftForStatus(ask);
  let drafts = [...ask.drafts];
  if (!draft) {
    draft = await draftForAsk(
      ask,
      charter,
      deps.model,
      ask.status === "flagged" ? "clarifying_question" : "change_order",
    );
    drafts = [...drafts, draft];
  }
  const edited: DraftRecord = { type: draft.type, text };
  drafts = drafts.map((existing) => (existing === draft ? edited : existing));
  if (nudgeDraft) {
    drafts = drafts.filter((existing) => existing.type !== "nudge");
    await sendDraft(deps, session, text);
    const saved = await deps.store.saveAsk(session.id, { ...ask, drafts });
    return { session, ask: saved };
  }
  await sendDraft(deps, session, text);
  const saved = await deps.store.saveAsk(session.id, {
    ...ask,
    status: "sent",
    sentAt: session.simNow,
    drafts,
  });
  return { session, ask: saved };
}

export async function rejectAsk(
  deps: OwnerDeps,
  input: { session: SessionRecord | null; askId: string },
): Promise<OwnerActionResult> {
  const session = requireSession(input.session);
  const ask = await askFor(deps, session.id, input.askId);
  if (!APPROVABLE_STATUSES.has(ask.status)) {
    throw invalidState("This ask can no longer be rejected.");
  }
  const saved = await deps.store.saveAsk(session.id, { ...ask, status: "rejected" });
  return { session, ask: saved };
}

function reducedEstimate(ask: Ask, charter: Charter): Estimate {
  const counterScope = ask.clientReply?.counter?.scope?.trim();
  if (counterScope) {
    const matched = findRateCardItem(charter, counterScope);
    if (matched) {
      return priceEstimate(
        { askText: ask.text, rateCardItems: [matched.name], hoursGuess: matched.hours },
        charter,
      );
    }
  }
  // No recorded counter match: the shortest rate-card item whose name
  // extends an originally quoted item is the reduced scope (the blog
  // without posts extends "Blog setup"). The agent only re-prices what
  // the owner chose to re-quote; it never discounts on its own.
  const originalNames = (ask.estimate?.items ?? []).map((item) => normaliseText(item.name));
  const candidates = charter.rateCard.items.filter((item) => {
    const name = normaliseText(item.name);
    return originalNames.some(
      (original) => original.length > 0 && name !== original && name.startsWith(original),
    );
  });
  candidates.sort((a, b) => a.name.length - b.name.length || a.hours - b.hours);
  const variant = candidates[0];
  if (variant) {
    return priceEstimate(
      { askText: ask.text, rateCardItems: [variant.name], hoursGuess: variant.hours },
      charter,
    );
  }
  if (ask.estimate) {
    return repricedEstimate(ask.estimate, charter);
  }
  return priceEstimate({ askText: ask.text, rateCardItems: [], hoursGuess: null }, charter);
}

export async function negotiateAsk(
  deps: OwnerDeps,
  input: { session: SessionRecord | null; askId: string; option: unknown },
): Promise<OwnerActionResult> {
  if (input.option !== "hold" && input.option !== "requote") {
    throw invalidBody('Option must be "hold" or "requote".');
  }
  const session = requireSession(input.session);
  const charter = await charterFor(deps, session.id);
  const ask = await askFor(deps, session.id, input.askId);
  if (ask.status !== "negotiating" && ask.status !== "quoted") {
    throw invalidState("Only a quoted or negotiating ask can be negotiated.");
  }

  if (input.option === "hold") {
    const withHoldNote = await draftHoldNote(ask, charter, deps.model);
    const saved = await deps.store.saveAsk(session.id, withHoldNote);
    return { session, ask: saved };
  }

  const estimate = reducedEstimate(ask, charter);
  assertFiniteEstimate(estimate);
  const newAsk: Ask = {
    ...ask,
    id: deps.newId(),
    status: "quoted",
    class: "quote",
    estimate,
    decision: {
      rule: ask.decision?.rule === "P4" ? "P4" : "P3",
      action: "quote",
      by: "policy",
    },
    drafts: [],
    clientReply: null,
    sentAt: undefined,
    nudgedAt: undefined,
  };
  const drafts = [
    await draftForAsk(newAsk, charter, deps.model, "change_order"),
    await draftForAsk(newAsk, charter, deps.model, "client_note"),
  ];
  const withDrafts: Ask = { ...newAsk, drafts };
  await deps.store.saveAsk(session.id, { ...ask, status: "superseded" });
  const saved = await deps.store.saveAsk(session.id, withDrafts);
  return { session, ask: saved };
}

const RESOLVE_OUTCOMES = new Set(["ask", "included", "quote", "drop"]);

export async function resolveAsk(
  deps: OwnerDeps,
  input: { session: SessionRecord | null; askId: string; body: unknown },
): Promise<OwnerActionResult> {
  if (!isRecord(input.body)) {
    throw invalidBody("A resolve outcome is required.");
  }
  const { outcome, itemId, hours } = input.body as {
    outcome?: unknown;
    itemId?: unknown;
    hours?: unknown;
  };
  if (typeof outcome !== "string" || !RESOLVE_OUTCOMES.has(outcome)) {
    throw invalidBody('Outcome must be "ask", "included", "quote" or "drop".');
  }
  if (itemId !== undefined && typeof itemId !== "string") {
    throw invalidBody("itemId must be a rate-card item name.");
  }
  if (
    hours !== undefined &&
    (typeof hours !== "number" || !Number.isFinite(hours) || hours <= 0 || hours > MAX_MODEL_HOURS)
  ) {
    throw invalidBody("hours must be a positive number.");
  }

  const session = requireSession(input.session);
  const charter = await charterFor(deps, session.id);
  const ask = await askFor(deps, session.id, input.askId);
  if (ask.status !== "flagged") {
    throw invalidState("Only a flagged ask can be settled.");
  }

  if (outcome === "drop") {
    const saved = await deps.store.saveAsk(session.id, { ...ask, status: "rejected" });
    return { session, ask: saved };
  }
  if (outcome === "included") {
    const saved = await deps.store.saveAsk(session.id, {
      ...ask,
      status: "logged",
      class: "included",
      estimate: null,
    });
    return { session, ask: saved };
  }
  if (outcome === "ask") {
    let draft = ask.drafts.find((entry) => entry.type === "clarifying_question");
    let drafts = [...ask.drafts];
    if (!draft) {
      draft = await draftForAsk(ask, charter, deps.model, "clarifying_question");
      drafts = [...drafts, draft];
    }
    await sendDraft(deps, session, draft.text);
    const saved = await deps.store.saveAsk(session.id, {
      ...ask,
      status: "sent",
      sentAt: session.simNow,
      drafts,
    });
    return { session, ask: saved };
  }

  // outcome === "quote"
  let estimate: Estimate;
  if (itemId !== undefined) {
    const matched = itemId.trim().length > 0 ? findRateCardItem(charter, itemId) : undefined;
    if (!matched) {
      throw invalidBody("itemId does not match a rate-card item.");
    }
    if (hours !== undefined) {
      const price = round2(hours * charter.rateCard.hourlyRate);
      estimate = {
        items: [{ name: matched.name, hours, price, basis: "rate_card" }],
        hours: round2(hours),
        price,
        basis: "rate_card",
      };
    } else {
      estimate = priceEstimate(
        { askText: ask.text, rateCardItems: [matched.name], hoursGuess: matched.hours },
        charter,
      );
    }
  } else if (hours !== undefined) {
    estimate = priceEstimate({ askText: ask.text, rateCardItems: [], hoursGuess: hours }, charter);
  } else if (ask.estimate) {
    estimate = repricedEstimate(ask.estimate, charter);
  } else {
    estimate = priceEstimate({ askText: ask.text, rateCardItems: [], hoursGuess: null }, charter);
  }

  assertFiniteEstimate(estimate);
  const quoted: Ask = {
    ...ask,
    status: "quoted",
    class: "quote",
    estimate,
    decision: { rule: "P3", action: "quote", by: "policy" },
    drafts: [],
  };
  const drafts = [
    await draftForAsk(quoted, charter, deps.model, "change_order"),
    await draftForAsk(quoted, charter, deps.model, "client_note"),
  ];
  const saved = await deps.store.saveAsk(session.id, { ...quoted, drafts });
  return { session, ask: saved };
}

export async function giveAsk(
  deps: OwnerDeps,
  input: { session: SessionRecord | null; askId: string },
): Promise<OwnerActionResult> {
  const session = requireSession(input.session);
  const charter = await charterFor(deps, session.id);
  const ask = await askFor(deps, session.id, input.askId);
  if (ask.status !== "quoted" && ask.status !== "approved" && ask.status !== "edited") {
    throw invalidState("Only a quoted ask can be given as no-charge.");
  }
  const applied = await applyGoodwillGive(deps, session, charter, ask);
  if (!applied.ok) {
    throw new OwnerActionError(
      409,
      applied.code,
      applied.code === "goodwill_cap_exceeded"
        ? "This ask is over the per-item goodwill cap."
        : "There is not enough goodwill budget left this month.",
    );
  }
  let draft = ask.drafts.find((entry) => entry.type === "goodwill_note");
  let drafts = [...ask.drafts];
  if (!draft) {
    draft = await draftForAsk(ask, charter, deps.model, "goodwill_note");
    drafts = [...drafts, draft];
  }
  await sendDraft(deps, session, draft.text);
  const saved = await deps.store.saveAsk(session.id, { ...ask, status: "given", drafts });
  return { session, ask: saved };
}

export async function advanceSessionClock(
  deps: OwnerDeps,
  input: { session: SessionRecord | null; days: unknown },
): Promise<{ session: SessionRecord }> {
  if (
    typeof input.days !== "number" ||
    !Number.isFinite(input.days) ||
    input.days < 0 ||
    input.days > MAX_ADVANCE_DAYS
  ) {
    throw invalidBody("days must be a non-negative number.");
  }
  const session = requireSession(input.session);
  const charter = await charterFor(deps, session.id);
  let newSimNow: string;
  try {
    newSimNow = advanceDays(session.simNow, input.days);
  } catch {
    throw invalidBody("days must be a non-negative number.");
  }
  await deps.store.setSimNow(session.id, newSimNow);

  const asks = await deps.store.listAsks(session.id);
  const messages = await deps.store.listMessages(session.id);
  const newTime = Date.parse(newSimNow);
  for (const ask of asks) {
    if (ask.status !== "sent" || ask.nudgedAt) {
      continue;
    }
    if (ask.drafts.some((draft) => draft.type === "nudge")) {
      continue;
    }
    let sentAt = ask.sentAt ?? undefined;
    if (!sentAt) {
      // Fallback for a sent ask recorded before sentAt existed: the owner
      // thread message carrying a current draft text marks the send time.
      const draftTexts = new Set(ask.drafts.map((draft) => draft.text));
      sentAt = messages.find(
        (message) => message.role === "owner" && draftTexts.has(message.text),
      )?.simAt;
    }
    if (!sentAt) {
      continue;
    }
    const sentTime = Date.parse(sentAt);
    if (Number.isNaN(sentTime) || Number.isNaN(newTime)) {
      continue;
    }
    const elapsedHours = (newTime - sentTime) / 3_600_000;
    if (elapsedHours < deps.config.followupAfterHours) {
      continue;
    }
    const withNudge = await draftNudge(ask, charter, deps.model);
    await deps.store.saveAsk(session.id, { ...withNudge, sentAt, nudgedAt: newSimNow });
  }
  return { session: { ...session, simNow: newSimNow } };
}

function fieldOf(record: Record<string, unknown>, snake: string, camel: string): unknown {
  return record[snake] !== undefined ? record[snake] : record[camel];
}

function nonNegativeNumber(value: unknown, field: string, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) {
    throw invalidBody(`${field} must be a non-negative number.`);
  }
  return value;
}

export async function patchCharter(
  deps: OwnerDeps,
  input: { session: SessionRecord | null; body: unknown },
): Promise<{ session: SessionRecord; charter: Charter }> {
  const body = input.body === undefined ? {} : input.body;
  if (!isRecord(body)) {
    throw invalidBody("Charter patch must be an object.");
  }

  let hourlyRate: number | undefined;
  let items: Charter["rateCard"]["items"] | undefined;
  const rateCardRaw = fieldOf(body, "rate_card", "rateCard");
  if (rateCardRaw !== undefined) {
    if (!isRecord(rateCardRaw)) {
      throw invalidBody("rate_card must be an object.");
    }
    const hourlyRaw = fieldOf(rateCardRaw, "hourly_rate", "hourlyRate");
    if (hourlyRaw !== undefined) {
      hourlyRate = nonNegativeNumber(hourlyRaw, "rate_card.hourly_rate", MAX_HOURLY_RATE);
    }
    if (rateCardRaw.items !== undefined) {
      const parsedItems = RateCardItemSchema.array().safeParse(rateCardRaw.items);
      if (!parsedItems.success) {
        throw invalidBody("rate_card.items must be rate-card items with a name and hours.");
      }
      if (parsedItems.data.some((item) => item.hours > MAX_RATE_CARD_ITEM_HOURS)) {
        throw invalidBody("rate_card.items hours are out of range.");
      }
      items = parsedItems.data;
    }
  }

  let hoursPerMonth: number | undefined;
  let perItemCapHours: number | undefined;
  let autoReply: boolean | undefined;
  const goodwillRaw = body.goodwill;
  if (goodwillRaw !== undefined) {
    if (!isRecord(goodwillRaw)) {
      throw invalidBody("goodwill must be an object.");
    }
    const hoursRaw = fieldOf(goodwillRaw, "hours_per_month", "hoursPerMonth");
    if (hoursRaw !== undefined) {
      hoursPerMonth = nonNegativeNumber(hoursRaw, "goodwill.hours_per_month", MAX_GOODWILL_HOURS);
    }
    const capRaw = fieldOf(goodwillRaw, "per_item_cap_hours", "perItemCapHours");
    if (capRaw !== undefined) {
      perItemCapHours = nonNegativeNumber(
        capRaw,
        "goodwill.per_item_cap_hours",
        MAX_GOODWILL_HOURS,
      );
    }
    const autoRaw = fieldOf(goodwillRaw, "auto_reply", "autoReply");
    if (autoRaw !== undefined) {
      if (typeof autoRaw !== "boolean") {
        throw invalidBody("goodwill.auto_reply must be a boolean.");
      }
      autoReply = autoRaw;
    }
  }

  const session = requireSession(input.session);
  const charter = await charterFor(deps, session.id);
  const merged: Charter = {
    ...charter,
    rateCard: {
      hourlyRate: hourlyRate ?? charter.rateCard.hourlyRate,
      items: items ?? charter.rateCard.items,
    },
    goodwill: {
      hoursPerMonth: hoursPerMonth ?? charter.goodwill.hoursPerMonth,
      perItemCapHours: perItemCapHours ?? charter.goodwill.perItemCapHours,
      autoReply: autoReply ?? charter.goodwill.autoReply,
    },
  };
  // The merged card must never price an item to a non-finite amount, even
  // when a newly patched rate meets pre-existing item hours.
  const pricesOverflow = merged.rateCard.items.some(
    (item) => !Number.isFinite(item.hours * merged.rateCard.hourlyRate),
  );
  if (pricesOverflow) {
    throw invalidBody("Charter patch is not valid.");
  }
  const parsed = CharterSchema.safeParse(merged);
  if (!parsed.success) {
    throw invalidBody("Charter patch is not valid.");
  }
  await deps.store.updateCharter(session.id, parsed.data);
  return { session, charter: parsed.data };
}
