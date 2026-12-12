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
  const curr = currency.trim();
  // "$" is the USD symbol the scan normalises to USD, so it must render in
  // the canonical no-space form ($600), not "$ 600".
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

// Amount tokens are numbers carrying a currency or an hour unit. Bare
// referential numbers ("3 posts", "two rounds") are not amounts. Money
// tokens keep their currency: a token in any currency other than the
// charter's differs from the computed estimate even when the number
// happens to match (prose "€600" invents a price the code never quoted),
// so the whole draft is rejected rather than deduped against the
// code-injected line.
const NUM_PATTERN = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const SYMBOL_CURRENCIES: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP", "¥": "JPY" };
const WORD_CURRENCIES: Record<string, string> = {
  dollar: "USD",
  dollars: "USD",
  euro: "EUR",
  euros: "EUR",
  pound: "GBP",
  pounds: "GBP",
  yen: "JPY",
  buck: "USD",
  bucks: "USD",
  franc: "CHF",
  francs: "CHF",
  peso: "MXN",
  pesos: "MXN",
  rupee: "INR",
  rupees: "INR",
  rand: "ZAR",
  shekel: "ILS",
  shekels: "ILS",
  zloty: "PLN",
  zlotys: "PLN",
  forint: "HUF",
  forints: "HUF",
  baht: "THB",
  dong: "VND",
  ringgit: "MYR",
  rupiah: "IDR",
  kuna: "HRK",
  naira: "NGN",
  cedi: "GHS",
  // Ambiguous currency words keep their own uppercased form as a sentinel
  // currency, so they still count as money that must match the charter.
  kroner: "KRONER",
  krone: "KRONE",
  kronor: "KRONOR",
  koruna: "KORUNA",
  dinar: "DINAR",
  dinars: "DINAR",
  dirham: "DIRHAM",
  dirhams: "DIRHAM",
  riyal: "RIYAL",
  riyals: "RIYAL",
  shilling: "SHILLING",
  shillings: "SHILLING",
  lira: "LIRA",
  leu: "LEU",
  lei: "LEI",
  lev: "LEV",
};
const WORD_CURRENCY_PATTERN = Object.keys(WORD_CURRENCIES).join("|");
// Three-letter codes recognised even when written lowercase; an all-
// uppercase three-letter token adjacent to a number is treated as a code
// regardless (CHF, CAD, ...), while ordinary lowercase words ("for 600")
// are not money.
const KNOWN_CURRENCY_CODES = new Set([
  "usd",
  "eur",
  "gbp",
  "jpy",
  "chf",
  "cad",
  "aud",
  "nzd",
  "hkd",
  "sgd",
  "sek",
  "nok",
  "dkk",
  "isk",
  "pln",
  "czk",
  "huf",
  "try",
  "ils",
  "aed",
  "sar",
  "qar",
  "kwd",
  "inr",
  "pkr",
  "lkr",
  "npr",
  "zar",
  "mxn",
  "brl",
  "ars",
  "clp",
  "cop",
  "pen",
  "vnd",
  "thb",
  "myr",
  "idr",
  "php",
  "cny",
  "twd",
  "krw",
  "rub",
  "uah",
  "ron",
  "bgn",
  "rsd",
  "ghs",
  "ngn",
  "kes",
  "mad",
  "egp",
]);
const HOURS_RE = /(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b/gi;

function normaliseCurrency(currency: string): string {
  const trimmed = currency.trim();
  const symbolCurrency = SYMBOL_CURRENCIES[trimmed];
  if (symbolCurrency) {
    return symbolCurrency;
  }
  const wordCurrency = WORD_CURRENCIES[trimmed.toLowerCase()];
  return wordCurrency ?? trimmed.toUpperCase();
}

// Any adjacent three-letter code or currency word is a money token, not
// just USD/EUR/GBP/JPY: "CHF 450", "CAD 450", "450 Swiss francs" and
// "CA$600" all invent a price, so each must face the same charter-currency
// check as a dollar amount.
function moneyRegex(): RegExp {
  return new RegExp(
    `(?:\\b(?<letterPrefix>[A-Za-z]{1,3})(?<symbolWithPrefix>[$€£¥])\\s*(?<symbolWithPrefixAmount>${NUM_PATTERN})|(?<symbolPrefix>[$€£¥])\\s*(?<symbolPrefixAmount>${NUM_PATTERN})|\\b(?<codePrefix>[A-Za-z]{3})\\s*-?\\s*(?<codePrefixAmount>${NUM_PATTERN})|\\b(?<wordPrefix>${WORD_CURRENCY_PATTERN})\\s*(?<wordPrefixAmount>${NUM_PATTERN})|(?<wordSuffixAmount>${NUM_PATTERN})\\s*-?\\s*(?:swiss\\s+)?(?<wordSuffix>${WORD_CURRENCY_PATTERN})\\b|(?<codeSuffixAmount>${NUM_PATTERN})\\s*-?\\s*(?<codeSuffix>[A-Za-z]{3})\\b|(?<symbolSuffixAmount>${NUM_PATTERN})\\s*(?<symbolSuffix>[$€£¥]))`,
    "gi",
  );
}

function currencyCode(raw: string): string | undefined {
  if (/^[A-Z]{3}$/.test(raw)) {
    return raw;
  }
  const lower = raw.toLowerCase();
  return KNOWN_CURRENCY_CODES.has(lower) ? lower.toUpperCase() : undefined;
}

const LETTER_SYMBOL_CURRENCIES: Record<string, string> = {
  US: "USD",
  CA: "CAD",
  AU: "AUD",
  HK: "HKD",
  NZ: "NZD",
  SG: "SGD",
};

function currencyForLetterSymbol(prefix: string, symbol: string): string {
  if (symbol !== "$") {
    return SYMBOL_CURRENCIES[symbol] ?? symbol;
  }
  const upper = prefix.toUpperCase();
  return LETTER_SYMBOL_CURRENCIES[upper] ?? upper;
}

interface MoneyToken {
  value: number;
  currency: string;
}

function currencyForWord(word: string): string {
  return WORD_CURRENCIES[word.toLowerCase()] ?? word.toUpperCase();
}

function moneyTokens(prose: string): MoneyToken[] {
  const tokens: MoneyToken[] = [];
  for (const match of prose.matchAll(moneyRegex())) {
    const groups = match.groups ?? {};
    let tokenCurrency: string | undefined;
    let raw: string | undefined;
    if (groups.symbolWithPrefix !== undefined) {
      tokenCurrency = currencyForLetterSymbol(groups.letterPrefix ?? "", groups.symbolWithPrefix);
      raw = groups.symbolWithPrefixAmount;
    } else if (groups.symbolPrefix !== undefined) {
      tokenCurrency = SYMBOL_CURRENCIES[groups.symbolPrefix];
      raw = groups.symbolPrefixAmount;
    } else if (groups.codePrefix !== undefined) {
      tokenCurrency = currencyCode(groups.codePrefix);
      raw = groups.codePrefixAmount;
    } else if (groups.wordPrefix !== undefined) {
      tokenCurrency = currencyForWord(groups.wordPrefix);
      raw = groups.wordPrefixAmount;
    } else if (groups.wordSuffix !== undefined) {
      tokenCurrency = currencyForWord(groups.wordSuffix);
      raw = groups.wordSuffixAmount;
    } else if (groups.codeSuffix !== undefined) {
      tokenCurrency = currencyCode(groups.codeSuffix);
      raw = groups.codeSuffixAmount;
    } else if (groups.symbolSuffix !== undefined) {
      tokenCurrency = SYMBOL_CURRENCIES[groups.symbolSuffix];
      raw = groups.symbolSuffixAmount;
    }
    if (tokenCurrency !== undefined && raw !== undefined) {
      const value = Number.parseFloat(raw.replace(/,/g, ""));
      if (Number.isFinite(value)) {
        tokens.push({ value, currency: tokenCurrency });
      }
    }
  }
  return tokens;
}

// Spelled-out amounts ("six hundred dollars", "ten hours") are amounts too:
// a live model could invent either wording, so number-word sequences
// followed by a currency or hour unit face the same scan as digits.
const SMALL_NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};
const SCALE_NUMBER_WORDS: Record<string, number> = {
  hundred: 100,
  thousand: 1000,
  million: 1000000,
  billion: 1000000000,
};
const HOUR_WORDS = new Set(["h", "hr", "hrs", "hour", "hours"]);

function isNumberWord(word: string | undefined): boolean {
  return (
    word !== undefined &&
    (word in SMALL_NUMBER_WORDS || word in SCALE_NUMBER_WORDS || word === "a" || word === "an")
  );
}

function spelledValue(words: string[]): number | undefined {
  let total = 0;
  let current = 0;
  let decimal = 0;
  let decimalDivisor = 1;
  let inDecimal = false;
  let seen = false;
  for (const word of words) {
    if (word === "and") {
      continue;
    }
    if (word === "point") {
      inDecimal = true;
      continue;
    }
    seen = true;
    if (inDecimal) {
      const digit = SMALL_NUMBER_WORDS[word];
      if (digit === undefined || digit > 9) {
        return undefined;
      }
      decimalDivisor /= 10;
      decimal += digit * decimalDivisor;
      continue;
    }
    if (word === "a" || word === "an") {
      current += 1;
      continue;
    }
    if (word === "hundred") {
      current = (current === 0 ? 1 : current) * 100;
      continue;
    }
    const scale = SCALE_NUMBER_WORDS[word];
    if (scale !== undefined) {
      total += (current === 0 ? 1 : current) * scale;
      current = 0;
      continue;
    }
    const small = SMALL_NUMBER_WORDS[word];
    if (small === undefined) {
      return undefined;
    }
    current += small;
  }
  return seen ? total + current + decimal : undefined;
}

function spelledAmountTokens(prose: string): { money: MoneyToken[]; hours: number[] } {
  const money: MoneyToken[] = [];
  const hours: number[] = [];
  const words =
    prose
      .toLowerCase()
      .replace(/-/g, " ")
      .match(/[a-z]+/g) ?? [];
  let i = 0;
  while (i < words.length) {
    const word = words[i] ?? "";
    const next = words[i + 1];
    const startsNumber =
      word in SMALL_NUMBER_WORDS ||
      word in SCALE_NUMBER_WORDS ||
      ((word === "a" || word === "an") &&
        next !== undefined &&
        (next in SCALE_NUMBER_WORDS || next in WORD_CURRENCIES || HOUR_WORDS.has(next)));
    if (!startsNumber) {
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < words.length) {
      const candidate = words[j] ?? "";
      if (candidate === "point" && isNumberWord(words[j + 1])) {
        j += 1;
        continue;
      }
      if (candidate === "and" && isNumberWord(words[j + 1])) {
        j += 1;
        continue;
      }
      if (candidate in SMALL_NUMBER_WORDS || candidate in SCALE_NUMBER_WORDS) {
        j += 1;
        continue;
      }
      break;
    }
    const value = spelledValue(words.slice(i, j));
    if (value !== undefined) {
      let unitIndex = j;
      if (
        words[unitIndex] === "swiss" &&
        words[unitIndex + 1] !== undefined &&
        words[unitIndex + 1] in WORD_CURRENCIES
      ) {
        unitIndex += 1;
      }
      const unit = words[unitIndex];
      if (unit !== undefined && unit in WORD_CURRENCIES) {
        money.push({ value, currency: currencyForWord(unit) });
      } else if (unit !== undefined && HOUR_WORDS.has(unit)) {
        hours.push(value);
      }
    }
    i = j;
  }
  return { money, hours };
}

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
// estimate, in value or in currency, or any amount at all where the draft
// type carries none (answer, clarifying question, and money in a goodwill
// note). A matching amount in the charter currency is not a mismatch;
// code injection still appends the canonical line unless that exact line
// is already present, so price, hours and basis always come from code.
export function amountMismatches(
  prose: string,
  ask: Ask,
  draftType: DraftType,
  currency = "USD",
): boolean {
  const spelled = spelledAmountTokens(prose);
  const money = [...moneyTokens(prose), ...spelled.money];
  const hours = [...tokenValues(HOURS_RE, prose), ...spelled.hours];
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
  const expectedCurrency = normaliseCurrency(currency);
  if (
    money.some(
      (token) =>
        token.currency !== expectedCurrency ||
        !closeTo(token.value, ask.estimate?.price ?? Number.NaN),
    )
  ) {
    return true;
  }
  return hours.some((value) => !closeTo(value, ask.estimate?.hours ?? Number.NaN));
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
// present. Matching amounts in prose ("$600 for 10h") must never suppress
// the code-injected Estimate line, or its basis never reaches the draft.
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
