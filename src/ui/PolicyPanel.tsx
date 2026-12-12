import { useState } from "react";
import type { SessionState } from "./api.ts";
import { policyConfigLine, policyRows } from "./panels.ts";

// "How it decides": the live policy table. Rows come from the same
// POLICY_ROWS array the engine walks, with thresholds interpolated from
// the session config — never typed literals.

export function PolicyPanel({ state }: { state: SessionState }) {
  const [expanded, setExpanded] = useState(false);
  const remaining = Math.max(
    0,
    state.ledger.goodwillHoursPerMonth - state.ledger.goodwillHoursGiven,
  );
  const rows = policyRows(state.config, state.charter, {
    remainingGoodwillHours: remaining,
  });

  return (
    <section aria-label="How it decides">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex min-h-11 items-center text-base font-semibold text-neutral-900 underline-offset-2 hover:underline"
      >
        How it decides
      </button>
      {expanded ? (
        <div className="mt-1">
          <p className="text-sm text-neutral-700">{policyConfigLine(state.config)}</p>
          <ol className="mt-2 list-none space-y-1.5">
            {rows.map((row) => (
              <li
                key={row.rule}
                className="rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs text-neutral-700"
              >
                {row.text}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </section>
  );
}
