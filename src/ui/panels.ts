import { goodwillMoneyEquivalent } from "../core/ledger.ts";
import { POLICY_ROWS } from "../core/policy.ts";
import type { Charter, DecisionAction, DecisionRule } from "../core/schemas.ts";
import type { AccuracyGate, AccuracyMetrics, AccuracyPayload, SessionState } from "./api.ts";
import {
  formatServerHours,
  formatServerMoney,
  formatSimulatedTime,
  statusLabelFor,
} from "./thread.ts";

// Pure view models for the ledger, policy and accuracy panels, mirroring
// thread.ts: every value below is formatted from server-computed state
// (ledger totals, live config, recomputed accuracy). Nothing here prices,
// decides, or recomputes a metric of its own.

// The one place the scripted-mode wording lives: shown whenever the server
// state reports the fake backend, so a scripted answer is never live.
export function scriptedBanner(backend: "live" | "fake"): string | null {
  return backend === "fake"
    ? "Scripted demo. The live model is not connected, so answers come from recorded examples."
    : null;
}

export interface LedgerTiles {
  agreedLabel: string;
  quotedLabel: string;
  goodwillLabel: string;
  goodwillMoneyLabel: string;
}

export function ledgerTiles(state: SessionState): LedgerTiles {
  const { ledger, charter } = state;
  const currency = charter.currency;
  const goodwillMoney = goodwillMoneyEquivalent(
    ledger.goodwillHoursGiven,
    charter.rateCard.hourlyRate,
  );
  return {
    agreedLabel: `Agreed ${formatServerMoney(ledger.agreed, currency)}`,
    quotedLabel: `Quoted, not agreed ${formatServerMoney(ledger.quotedNotAgreed, currency)}`,
    goodwillLabel:
      `Goodwill given ${formatServerHours(ledger.goodwillHoursGiven)} ` +
      `of ${formatServerHours(ledger.goodwillHoursPerMonth)}`,
    goodwillMoneyLabel: `${formatServerMoney(goodwillMoney, currency)} equivalent`,
  };
}

export interface HistoryRow {
  at: string;
  ask: string;
  rule: string;
  action: string;
  amountLabel: string;
  status: string;
}

// Statuses whose estimate price is an amount in play. A given ask shows
// its hours instead (no amount is due); logged, flagged and rejected asks
// carry no amount line.
const AMOUNT_STATUSES: ReadonlySet<string> = new Set([
  "quoted",
  "approved",
  "edited",
  "sent",
  "accepted",
  "negotiating",
  "declined",
  "lapsed",
  "superseded",
]);

export function historyRows(state: SessionState): HistoryRow[] {
  const messageById = new Map(state.thread.messages.map((message) => [message.id, message]));
  return state.asks.map((ask) => {
    let amountLabel = "—";
    if (ask.estimate && ask.status === "given") {
      amountLabel = formatServerHours(ask.estimate.hours);
    } else if (ask.estimate && AMOUNT_STATUSES.has(ask.status)) {
      amountLabel = formatServerMoney(ask.estimate.price, state.charter.currency);
    }
    return {
      at: formatSimulatedTime(messageById.get(ask.messageId)?.simAt ?? ""),
      ask: ask.text,
      rule: ask.decision?.rule ?? "—",
      action: ask.decision?.action ?? ask.status,
      amountLabel,
      status: statusLabelFor(ask),
    };
  });
}

export interface PanelConfig {
  k: number;
  lowConfidence: number;
  highConfidence: number;
  followupAfterHours: number;
}

export function policyConfigLine(config: PanelConfig): string {
  return (
    `k = ${config.k} · low confidence ${config.lowConfidence.toFixed(2)} · ` +
    `high confidence ${config.highConfidence.toFixed(2)} · ` +
    `follow-up after ${config.followupAfterHours}h`
  );
}

export interface PolicyRowView {
  rule: DecisionRule;
  action: DecisionAction;
  label: string;
  description: string;
  text: string;
}

export function policyRows(
  config: PanelConfig,
  charter: Charter,
  opts: { remainingGoodwillHours?: number } = {},
): PolicyRowView[] {
  const low = config.lowConfidence.toFixed(2);
  const high = config.highConfidence.toFixed(2);
  const cap = formatServerHours(charter.goodwill.perItemCapHours);
  const autoReply = charter.goodwill.autoReply ? "on" : "off";
  const remaining =
    opts.remainingGoodwillHours !== undefined
      ? ` (${formatServerHours(opts.remainingGoodwillHours)} remaining)`
      : "";
  const capText = `the per-ask cap of ${cap}`;
  const descriptions: Record<DecisionRule, string> = {
    P0:
      `Manipulation suspected, not grounded, confidence below ${low}, kind other, ` +
      "class ambiguous, a class that does not fit the kind, or too few valid samples; " +
      "flagged to the owner with a clarifying question",
    P5: "Kind question; draft an answer from the verified clause; owner approves",
    P1: `Class included, confidence at least ${high}; included; logged`,
    P1b:
      `Class included, ${low} to below ${high}; logged as included, marked ` +
      "low-confidence; owner confirms",
    P2:
      `Class goodwill-eligible, estimate basis rate_card, hours within ${capText} ` +
      `and the remaining goodwill budget${remaining}, auto-reply ${autoReply}, ` +
      `confidence at least ${high}; goodwill; auto-reply; budget debited`,
    P3:
      `Class quote or goodwill-eligible, confidence at least ${high}; quote; ` +
      "draft change order and client note; owner approves",
    P4:
      `Class quote or goodwill-eligible, ${low} to below ${high}; as P3, marked ` +
      "low-confidence; owner must confirm",
  };
  return POLICY_ROWS.map((row) => {
    const description = descriptions[row.rule];
    return {
      rule: row.rule,
      action: row.action,
      label: `${row.rule} ${row.action}`,
      description,
      text: `${row.rule} ${row.action} — ${description}`,
    };
  });
}

export function percentLabel(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

// Percent and raw decimal side by side, so the figure can be compared
// against `npx proviso score` output in either form.
export function accuracyMetricLabel(value: number): string {
  return `${percentLabel(value)} (${value.toFixed(4)})`;
}

// Gate mode verbatim from the run file when it carries one; otherwise
// derived from the recomputed class accuracy against the 0.85 gate.
export function accuracyGateLabel(payload: {
  gate?: AccuracyGate;
  metrics: { class_accuracy: number };
}): string {
  const mode =
    payload.gate?.mode ?? (payload.metrics.class_accuracy >= 0.85 ? "three-way" : "two-way");
  return mode === "three-way" ? "three-way" : "two-way (owner confirmation on everything)";
}

export interface AccuracyDisagreement {
  stored: AccuracyMetrics | null;
  recomputed: AccuracyMetrics;
}

export function accuracyDisagreement(payload: AccuracyPayload): AccuracyDisagreement | null {
  if (payload.metricsMatch !== false) {
    return null;
  }
  return {
    stored: payload.storedMetrics ?? payload.stored_metrics ?? null,
    recomputed: payload.metrics,
  };
}
