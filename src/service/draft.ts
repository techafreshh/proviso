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
// code injects every amount, and prose carrying any number at all is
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

function trimNumber(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  if (Number.isInteger(rounded)) {
    return String(rounded);
  }
  return String(Number.parseFloat(rounded.toFixed(2)));
}

export function formatMoney(amount: number, currency = "USD"): string {
  const trimmed = trimNumber(amount);
  const curr = currency.trim();
  // USD renders in the canonical no-space form ($600), not "$ 600".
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

export function plainEstimateText(ask: Ask, charter: Charter, draftType: DraftType): string {
  const injected = injectedLines(ask, charter, draftType);
  // Fixed intros only: interpolating the client ask text here would let a
  // price inside that text ("add a blog for $450") bypass the amount scan
  // and ride into the very fallback meant to replace invented amounts.
  let intro: string;
  switch (draftType) {
    case "change_order":
      intro = "Here is a change order.";
      break;
    case "client_note":
      intro = "Thanks for asking. Here is a short note on the change below.";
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

// The model writes no numbers at all (operator decision, Sat Dec 12 22:20
// WAT): any digit, currency symbol, uppercase ISO 4217 code, or listed
// number word in model-written prose rejects the draft in favour of the
// plain template, which carries the same code-injected lines. Four
// independent checks and nothing is parsed, so no phrasing can slip
// between alternatives the way the retired parse-and-compare scan allowed
// ("The total was 450 dollars." escaped it against a $600 estimate).
// Counts are not an exception: quantities belong to the ask, the charter
// and the rate card, and code injects them in the canonical lines.
export const NUMBER_WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
  "hundred",
  "thousand",
  "million",
  "billion",
  "dozen",
  "couple",
  "grand",
  "half",
  "quarter",
] as const;

const DIGIT_RE = /\p{Nd}/u;
const CURRENCY_SYMBOL_RE = /\p{Sc}/u;
// Whole word = not adjacent to a Unicode letter, digit or underscore, so
// "someone", "halfway" and "tone" stay clean while "Half" and "two." reject.
const NUMBER_WORD_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:${NUMBER_WORDS.join("|")})(?![\\p{L}\\p{N}_])`,
  "iu",
);
// ISO 4217 alphabetic codes, frozen at authoring time from
// Intl.supportedValuesOf("currency") on Node 22; a static literal so the
// rule cannot drift with the runtime's ICU data. Uppercase only.
const ISO_4217_CODES =
  "AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN " +
  "BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF " +
  "CLP CNY COP CRC CUC CUP CVE CZK DJF DKK DOP DZD EGP ERN " +
  "ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL " +
  "HRK HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS " +
  "KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD " +
  "MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD " +
  "NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR " +
  "RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SLL SOS " +
  "SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD " +
  "TZS UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XCG XDR " +
  "XOF XPF XSU YER ZAR ZMW ZWG ZWL";
const ISO_CODE_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:${ISO_4217_CODES.split(" ").join("|")})(?![\\p{L}\\p{N}_])`,
  "u",
);

export function modelProseHasForbiddenNumber(prose: string): boolean {
  return (
    DIGIT_RE.test(prose) ||
    CURRENCY_SYMBOL_RE.test(prose) ||
    NUMBER_WORD_RE.test(prose) ||
    ISO_CODE_RE.test(prose)
  );
}

// Back-compat wrapper: under the closed rule the estimate, draft type and
// charter currency no longer matter — any forbidden number rejects, and
// the plain template (with the same code-injected lines) replaces the
// draft. A rejection is a normal outcome: no error, decision untouched.
export function amountMismatches(
  prose: string,
  _ask?: Ask,
  _draftType?: DraftType,
  _currency?: string,
): boolean {
  return modelProseHasForbiddenNumber(prose);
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

// A canonical line is suppressed only when that exact line is already
// present. Prose carrying a number is rejected before rendering, so this
// only guards against duplicating an injected line verbatim.
function shouldAppendLine(line: string, renderedText: string): boolean {
  return !normaliseText(renderedText).includes(normaliseText(line));
}

export function renderDraft(
  output: DraftOutput,
  ask: Ask,
  charter: Charter,
  draftType: DraftType,
): DraftRecord {
  let text = renderModelText(output);
  for (const line of injectedLines(ask, charter, draftType)) {
    if (shouldAppendLine(line, text)) {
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
    if (amountMismatches(prose, ask, draftType, charter.currency)) {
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
