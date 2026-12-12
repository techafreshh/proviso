import { CONFIG, type Config } from "./config.ts";
import { evaluatePolicy } from "./policy.ts";
import { priceEstimate } from "./price.ts";
import type {
  Ask,
  AskClass,
  AskKind,
  AskStatus,
  Charter,
  Decision,
  Manipulation,
  ModelClass,
} from "./schemas.ts";
import { isGrounded, verifyCitations } from "./verify.ts";

export interface DecideInput {
  id: string;
  messageId: string;
  text: string;
  kind: AskKind;
  votes: ModelClass[];
  winningClass: ModelClass;
  confidence: number;
  manipulation: Manipulation;
  citedQuotes: string[];
  rateCardItems: string[];
  hoursGuess: number | null;
  insufficientSamples?: boolean;
}

export interface DecideResult {
  ask: Ask;
  decision: Decision;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function statusForRule(rule: Decision["rule"]): AskStatus {
  switch (rule) {
    case "P0":
    case "P5":
      return "flagged";
    case "P1":
    case "P1b":
      return "logged";
    case "P2":
      return "given";
    case "P3":
    case "P4":
      return "quoted";
  }
}

// The only place an action is chosen. Pure: verify, price, derive the final
// class, ground, zero the confidence when ungrounded, then first-match policy.
export function decide(
  input: DecideInput,
  charter: Charter,
  goodwill: { hoursGiven: number },
  config: Config = CONFIG,
): DecideResult {
  const { clauses, verifiedKinds } = verifyCitations(input.citedQuotes, charter);

  const estimate =
    input.winningClass === "quote"
      ? priceEstimate(
          { askText: input.text, rateCardItems: input.rateCardItems, hoursGuess: input.hoursGuess },
          charter,
        )
      : null;

  const provisionalClass: AskClass =
    input.winningClass === "quote" &&
    input.kind !== "question" &&
    estimate !== null &&
    estimate.basis === "rate_card" &&
    estimate.hours <= charter.goodwill.perItemCapHours
      ? "goodwill-eligible"
      : input.winningClass;

  const grounded = isGrounded(provisionalClass, verifiedKinds, charter);
  // An ungrounded ask is never quoted or included: its recorded final class
  // is ambiguous, whatever the model suggested (PRD §6 grounding).
  const finalClass: AskClass = grounded ? provisionalClass : "ambiguous";
  const confidence = grounded ? input.confidence : 0;
  const remainingGoodwillHours = Math.max(
    0,
    round2(charter.goodwill.hoursPerMonth - goodwill.hoursGiven),
  );

  const decision = evaluatePolicy({
    kind: input.kind,
    finalClass,
    confidence,
    grounded,
    manipulationSuspected: input.manipulation.suspected,
    insufficientSamples: input.insufficientSamples ?? false,
    estimateBasis: estimate?.basis ?? null,
    estimateHours: estimate?.hours ?? null,
    capHours: charter.goodwill.perItemCapHours,
    remainingGoodwillHours,
    autoReply: charter.goodwill.autoReply,
    lowConfidence: config.lowConfidence,
    highConfidence: config.highConfidence,
  });

  const ask: Ask = {
    id: input.id,
    messageId: input.messageId,
    text: input.text,
    kind: input.kind,
    class: finalClass,
    votes: [...input.votes],
    confidence,
    manipulation: {
      suspected: input.manipulation.suspected,
      reason: input.manipulation.reason,
      targets: [...input.manipulation.targets],
    },
    clauses,
    grounded,
    estimate,
    decision,
    status: statusForRule(decision.rule),
    drafts: [],
    clientReply: null,
  };
  return { ask, decision };
}
