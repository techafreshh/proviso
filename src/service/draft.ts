import type {
  Ask,
  Charter,
  DecisionRule,
  DraftOutput,
  DraftRecord,
  DraftType,
} from "../core/schemas.ts";
import { normaliseText } from "../core/verify.ts";
import { type ModelClient, parseDraftOutput } from "../llm/client.ts";

// Drafting service (PRD F9): the model writes words in the owner's voice,
// code injects every amount, and prose that invents a differing amount is
// rejected in favour of a plain code-written estimate. This layer never
// decides and never sends: it returns a new Ask with drafts stored and the
// status copied untouched, so nothing reaches the client without the owner.

export const DRAFT_TYPES_BY_RULE: Record<DecisionRule, DraftType[]> = {
  P0: ["clarifying_question"],
  P5: ["answer"],
  P1: [],
  P1b: [],
  P2: ["goodwill_note"],
  P3: ["change_order", "client_note"],
  P4: ["change_order", "client_note"],
};

const ESTIMATE_TYPES = new Set<DraftType>(["change_order", "client_note", "hold_note", "nudge"]);
const NO_AMOUNT_TYPES = new Set<DraftType>(["answer", "clarifying_question"]);

function trimNumber(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  if (Number.isInteger(rounded)) {
    return String(rounded);
  }
  return String(Number.parseFloat(rounded.toFixed(2)));
}

export function formatMoney(amount: number, currency = "USD"): string {
  const trimmed = trimNumber(amount);
  if (currency.toUpperCase() === "USD") {
    return `$${trimmed}`;
  }
  return `${currency} ${trimmed}`;
}

export function formatHours(hours: number): string {
  return `${trimNumber(hours)}h`;
}

// Verified scope lines for an ask, resolved through the charter: the clause
// source quote is preferred so the draft carries the verbatim line the
// decision rests on, falling back to the cited quote when no clause matches.
export function verifiedLinesFor(ask: Ask, charter: Charter): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const entry of ask.clauses) {
    if (!entry.verified) {
      continue;
    }
    let line = entry.quote;
    if (entry.id !== null) {
      const clause = charter.clauses.find((candidate) => candidate.id === entry.id);
      if (clause) {
        line = clause.sourceQuote ?? clause.text;
      }
    }
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const key = normaliseText(trimmed);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    lines.push(trimmed);
  }
  return lines;
}

export function injectedLines(ask: Ask, charter: Charter, draftType: DraftType): string[] {
  const lines: string[] = [];
  const estimate = ask.estimate;
  if (draftType === "goodwill_note") {
    lines.push(
      estimate
        ? `On the house — no charge. Hours debited: ${formatHours(estimate.hours)}.`
        : "On the house — no charge.",
    );
  } else if (ESTIMATE_TYPES.has(draftType) && estimate) {
    lines.push(
      `Estimate: ${formatMoney(estimate.price, charter.currency)} (${formatHours(estimate.hours)}, basis: ${estimate.basis}).`,
    );
  }
  for (const line of verifiedLinesFor(ask, charter)) {
    lines.push(`Scope line: ${line}`);
  }
  return lines;
}

function singleLine(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

export function plainEstimateText(ask: Ask, charter: Charter, draftType: DraftType): string {
  const injected = injectedLines(ask, charter, draftType);
  const askText = singleLine(ask.text);
  let intro: string;
  switch (draftType) {
    case "change_order":
      intro = askText ? `Here is a change order for ${askText}.` : "Here is a change order.";
      break;
    case "client_note":
      intro = askText
        ? `Thanks for asking. Here is a short note about ${askText}.`
        : "Thanks for asking.";
      break;
    case "goodwill_note":
      intro = "Thanks for asking.";
      break;
    case "nudge":
      intro = "Just following up on the open change order.";
      break;
    case "hold_note":
      intro = "Thanks for your message. The quoted price stands.";
      break;
    case "answer":
      intro =
        injected.length > 0
          ? "Thanks for asking."
          : "Thanks for asking. I can confirm that from the agreed scope and will follow up shortly.";
      break;
    case "clarifying_question":
      intro =
        "Could you tell me a little more about what you would like here? " +
        "I want to check the agreed scope before confirming anything.";
      break;
  }
  return [intro, ...injected].join("\n");
}

// Amount tokens are numbers carrying a currency or an hour unit. Bare
// referential numbers ("3 posts", "two rounds") are not amounts.
const MONEY_RE =
  /(?:[$€£¥]\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)|\b(?:USD|EUR|GBP|JPY)\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)|(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:USD|EUR|GBP|JPY|dollars?)\b)/gi;
const HOURS_RE = /(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b/gi;

function tokenValues(re: RegExp, prose: string): number[] {
  const values: number[] = [];
  for (const match of prose.matchAll(re)) {
    const raw = match.slice(1).find((group) => group !== undefined);
    if (raw !== undefined) {
      const value = Number.parseFloat(raw.replace(/,/g, ""));
      if (Number.isFinite(value)) {
        values.push(value);
      }
    }
  }
  return values;
}

function closeTo(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.005;
}

// True when the prose carries any amount that differs from the computed
// estimate, or any amount at all where the draft type carries none (answer,
// clarifying question, and money in a goodwill note). A matching amount in
// prose is not a mismatch; code injection still appends the canonical line
// unless the amount is already fully present.
export function amountMismatches(prose: string, ask: Ask, draftType: DraftType): boolean {
  const money = tokenValues(MONEY_RE, prose);
  const hours = tokenValues(HOURS_RE, prose);
  if (money.length === 0 && hours.length === 0) {
    return false;
  }
  if (NO_AMOUNT_TYPES.has(draftType)) {
    return true;
  }
  if (draftType === "goodwill_note") {
    if (money.length > 0) {
      return true;
    }
    if (!ask.estimate) {
      return hours.length > 0;
    }
    return hours.some((value) => !closeTo(value, ask.estimate?.hours ?? Number.NaN));
  }
  if (!ask.estimate) {
    return true;
  }
  if (money.some((value) => !closeTo(value, ask.estimate?.price ?? Number.NaN))) {
    return true;
  }
  return hours.some((value) => !closeTo(value, ask.estimate?.hours ?? Number.NaN));
}

export function findAmountMismatches(
  prose: string | DraftOutput,
  ask: Ask,
  draftType: DraftType,
): boolean {
  const text =
    typeof prose === "string"
      ? prose
      : [prose.subject ?? "", prose.body, ...prose.bullets].join("\n");
  return amountMismatches(text, ask, draftType);
}

function renderModelText(output: DraftOutput): string {
  const parts: string[] = [];
  const subject = output.subject?.trim() ?? "";
  if (subject.length > 0) {
    parts.push(`Subject: ${subject}`);
  }
  const body = output.body.trim();
  if (body.length > 0) {
    parts.push(body);
  }
  for (const bullet of output.bullets) {
    const trimmed = bullet.trim().replace(/^[-•]\s*/, "");
    if (trimmed.length > 0) {
      parts.push(`- ${trimmed}`);
    }
  }
  return parts.join("\n");
}

function shouldAppendLine(line: string, renderedText: string, ask: Ask): boolean {
  const normalisedText = normaliseText(renderedText);
  if (normalisedText.includes(normaliseText(line))) {
    return false;
  }
  if (line.startsWith("Estimate:")) {
    const estimate = ask.estimate;
    if (estimate) {
      const money = tokenValues(MONEY_RE, renderedText);
      const hours = tokenValues(HOURS_RE, renderedText);
      const moneyPresent = money.some((value) => closeTo(value, estimate.price));
      const hoursPresent = hours.some((value) => closeTo(value, estimate.hours));
      if (moneyPresent && hoursPresent) {
        return false;
      }
    }
    return true;
  }
  if (line.startsWith("On the house")) {
    if (normalisedText.includes("on the house")) {
      const hours = tokenValues(HOURS_RE, renderedText);
      if (
        ask.estimate &&
        hours.some((value) => closeTo(value, ask.estimate?.hours ?? Number.NaN))
      ) {
        return false;
      }
      if (!ask.estimate) {
        return false;
      }
    }
    return true;
  }
  if (line.startsWith("Scope line:")) {
    const content = line.slice("Scope line:".length).trim();
    return !normalisedText.includes(normaliseText(content));
  }
  return true;
}

export function renderDraft(
  output: DraftOutput,
  ask: Ask,
  charter: Charter,
  draftType: DraftType,
): DraftRecord {
  let text = renderModelText(output);
  for (const line of injectedLines(ask, charter, draftType)) {
    if (shouldAppendLine(line, text, ask)) {
      text = text.length > 0 ? `${text}\n${line}` : line;
    }
  }
  return { type: draftType, text };
}

function minimalFallbackText(ask: Ask, charter: Charter, draftType: DraftType): string {
  try {
    return plainEstimateText(ask, charter, draftType);
  } catch {
    if (draftType === "goodwill_note") {
      return ask.estimate
        ? `On the house — no charge. Hours debited: ${formatHours(ask.estimate.hours)}.`
        : "On the house — no charge.";
    }
    return "Thanks for asking.";
  }
}

export async function draftForAsk(
  ask: Ask,
  charter: Charter,
  model: ModelClient,
  draftType: DraftType,
): Promise<DraftRecord> {
  try {
    const raw = await model.draft({
      draftType,
      askText: ask.text,
      verifiedLines: verifiedLinesFor(ask, charter),
      styleNotes: charter.voice.styleNotes,
      voiceSample: charter.voice.sample,
    });
    const output = parseDraftOutput(raw);
    const prose = [output.subject ?? "", output.body, ...output.bullets].join("\n");
    if (prose.trim().length === 0) {
      return { type: draftType, text: plainEstimateText(ask, charter, draftType) };
    }
    if (amountMismatches(prose, ask, draftType)) {
      return { type: draftType, text: plainEstimateText(ask, charter, draftType), rejected: true };
    }
    return renderDraft(output, ask, charter, draftType);
  } catch {
    // A drafting failure never loses the decision: store the plain estimate
    // instead of propagating, so the message cannot fail over prose.
    return { type: draftType, text: minimalFallbackText(ask, charter, draftType) };
  }
}

export async function generateDraftsForDecision(
  ask: Ask,
  charter: Charter,
  model: ModelClient,
): Promise<Ask> {
  const rule = ask.decision?.rule;
  if (!rule) {
    return { ...ask, drafts: [...ask.drafts] };
  }
  const types = DRAFT_TYPES_BY_RULE[rule];
  if (types.length === 0) {
    return { ...ask, drafts: [...ask.drafts] };
  }
  const generated: DraftRecord[] = [];
  for (const draftType of types) {
    generated.push(await draftForAsk(ask, charter, model, draftType));
  }
  return {
    ...ask,
    drafts: [...ask.drafts.filter((draft) => !types.includes(draft.type)), ...generated],
  };
}

export async function draftHoldNote(ask: Ask, charter: Charter, model: ModelClient): Promise<Ask> {
  const draft = await draftForAsk(ask, charter, model, "hold_note");
  return {
    ...ask,
    drafts: [...ask.drafts.filter((existing) => existing.type !== "hold_note"), draft],
  };
}

export async function draftNudge(ask: Ask, charter: Charter, model: ModelClient): Promise<Ask> {
  const draft = await draftForAsk(ask, charter, model, "nudge");
  return {
    ...ask,
    drafts: [...ask.drafts.filter((existing) => existing.type !== "nudge"), draft],
  };
}
