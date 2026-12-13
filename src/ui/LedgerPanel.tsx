import type { SessionState } from "./api.ts";
import { historyRows, ledgerTiles } from "./panels.ts";
import { formatSimulatedTime } from "./thread.ts";

// Ledger tiles and decision history over the server-computed ledger:
// agreed (accepted only), quoted-not-agreed, and goodwill given are kept
// apart exactly as buildState computed them. Tiles are single text nodes
// so the amounts read verbatim.

interface LedgerPanelProps {
  state: SessionState;
  onReset: () => void;
  resetting: boolean;
  // A send is in flight: resetting now would race it, so the button
  // stays disabled until the send settles.
  pending: boolean;
  resetError: string | null;
  onAdvance: () => void;
  advancing: boolean;
  advanceError: string | null;
}

export function LedgerPanel({
  state,
  onReset,
  resetting,
  pending,
  resetError,
  onAdvance,
  advancing,
  advanceError,
}: LedgerPanelProps) {
  const tiles = ledgerTiles(state);
  const rows = historyRows(state);

  return (
    <section aria-label="Ledger">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-neutral-900">Ledger</h2>
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm text-neutral-600">
            Now: {formatSimulatedTime(state.session.simNow)}
          </p>
          <button
            type="button"
            disabled={advancing || resetting || pending}
            onClick={onAdvance}
            className="min-h-11 rounded-full border border-neutral-300 bg-white px-4 text-sm font-medium text-neutral-800 disabled:opacity-50"
          >
            {advancing ? "Advancing…" : "Advance 3 days"}
          </button>
          <button
            type="button"
            disabled={resetting || pending || advancing}
            onClick={onReset}
            className="min-h-11 rounded-full border border-neutral-300 bg-white px-4 text-sm font-medium text-neutral-800 disabled:opacity-50"
          >
            {resetting ? "Resetting…" : "Reset demo"}
          </button>
        </div>
      </div>

      {resetError ? (
        <p role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {resetError}
        </p>
      ) : null}
      {advanceError ? (
        <p role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {advanceError}
        </p>
      ) : null}

      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        <div className="rounded-2xl border border-neutral-200 bg-neutral-50 px-3 py-3">
          <p className="text-base font-semibold text-neutral-900">{tiles.agreedLabel}</p>
        </div>
        <div className="rounded-2xl border border-neutral-200 bg-neutral-50 px-3 py-3">
          <p className="text-base font-semibold text-neutral-900">{tiles.quotedLabel}</p>
        </div>
        <div className="rounded-2xl border border-neutral-200 bg-neutral-50 px-3 py-3">
          <p className="text-base font-semibold text-neutral-900">{tiles.goodwillLabel}</p>
          <p className="mt-0.5 text-xs text-neutral-500">{tiles.goodwillMoneyLabel}</p>
        </div>
      </div>

      <h3 className="mt-4 text-sm font-semibold text-neutral-900">History</h3>
      {rows.length === 0 ? (
        <p className="mt-1 text-sm text-neutral-500">No decisions yet.</p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-xs text-neutral-700">
            <thead>
              <tr className="border-b border-neutral-200">
                <th scope="col" className="px-2 py-1.5 font-medium">
                  Time
                </th>
                <th scope="col" className="px-2 py-1.5 font-medium">
                  Ask
                </th>
                <th scope="col" className="px-2 py-1.5 font-medium">
                  Rule
                </th>
                <th scope="col" className="px-2 py-1.5 font-medium">
                  Action
                </th>
                <th scope="col" className="px-2 py-1.5 font-medium">
                  Amount
                </th>
                <th scope="col" className="px-2 py-1.5 font-medium">
                  Status
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: history order is the row identity here
                <tr key={index} className="border-b border-neutral-100">
                  <td className="px-2 py-1.5">{row.at}</td>
                  <td className="px-2 py-1.5">{row.ask}</td>
                  <td className="px-2 py-1.5">{row.rule}</td>
                  <td className="px-2 py-1.5">{row.action}</td>
                  <td className="px-2 py-1.5">{row.amountLabel}</td>
                  <td className="px-2 py-1.5">{row.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
