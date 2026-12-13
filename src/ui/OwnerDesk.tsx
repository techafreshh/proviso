import { useState } from "react";
import { type AskState, postAskAction, type SessionState } from "./api.ts";
import {
  charterItemEntries,
  estimateText,
  isLowConfidence,
  partitionQueues,
  primaryDraftForAsk,
  scopeLinesForAsk,
  voteText,
} from "./lib.ts";

// Owner desk (PRD F10): flagged, awaiting-approval and negotiating queues.
// Nothing here decides or prices — every action posts to the issue-10
// endpoints and the returned full state replaces the client's state.

interface OwnerDeskProps {
  state: SessionState;
  onState: (next: SessionState) => void;
}

export function OwnerDesk({ state, onState }: OwnerDeskProps) {
  const [error, setError] = useState<string | null>(null);
  const queues = partitionQueues(state.asks);

  async function run(action: () => Promise<SessionState>) {
    setError(null);
    try {
      onState(await action());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
  }

  return (
    <section aria-label="Owner desk" className="flex flex-col gap-6">
      <div>
        <h2 className="text-xl font-semibold text-neutral-900">Owner desk</h2>
        <p className="text-sm text-neutral-600">
          Prepares a human decision — it does not replace reading the contract.
        </p>
      </div>
      {error !== null && (
        <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      )}
      <QueueSection
        title="Flagged"
        emptyText="No flagged asks."
        asks={queues.flagged}
        state={state}
        onAction={run}
      />
      <QueueSection
        title="Awaiting approval"
        emptyText="Nothing awaiting approval."
        asks={queues.awaitingApproval}
        state={state}
        onAction={run}
      />
      <QueueSection
        title="In negotiation"
        emptyText="Nothing in negotiation."
        asks={queues.negotiating}
        state={state}
        onAction={run}
      />
    </section>
  );
}

interface QueueSectionProps {
  title: string;
  emptyText: string;
  asks: AskState[];
  state: SessionState;
  onAction: (action: () => Promise<SessionState>) => Promise<void>;
}

function QueueSection({ title, emptyText, asks, state, onAction }: QueueSectionProps) {
  return (
    <section aria-label={title}>
      <h3 className="mb-2 text-base font-semibold text-neutral-900">{title}</h3>
      {asks.length === 0 ? (
        <p className="text-sm text-neutral-500">{emptyText}</p>
      ) : (
        <div className="flex flex-col gap-4">
          {asks.map((ask) => (
            <AskCard key={ask.id} ask={ask} state={state} onAction={onAction} />
          ))}
        </div>
      )}
    </section>
  );
}

interface AskCardProps {
  ask: AskState;
  state: SessionState;
  onAction: (action: () => Promise<SessionState>) => Promise<void>;
}

const buttonClass =
  "rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-900 disabled:opacity-50";
const primaryButtonClass =
  "rounded-md bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50";

function AskCard({ ask, state, onAction }: AskCardProps) {
  const { charter, config } = state;
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState("");
  const [resolveItem, setResolveItem] = useState<string>(() => {
    const firstEstimateItem = ask.estimate?.items[0]?.name;
    if (
      firstEstimateItem !== undefined &&
      charter.rateCard.items.some((item) => item.name === firstEstimateItem)
    ) {
      return firstEstimateItem;
    }
    return charter.rateCard.items[0]?.name ?? "";
  });

  const draft = primaryDraftForAsk(ask);
  const scope = scopeLinesForAsk(ask, charter);
  const estimate = estimateText(ask, charter.currency);
  const lowConfidence = isLowConfidence(ask, config);

  async function run(action: () => Promise<SessionState>) {
    setBusy(true);
    try {
      await onAction(action);
    } finally {
      setBusy(false);
    }
  }

  function startEditing() {
    setEditText(draft?.text ?? "");
    setEditing(true);
  }

  const showApprovalActions = ask.status !== "flagged";
  // A nudge card cannot be rejected: the server answers 409 for sent asks.
  const isNudgeCard = ask.status === "sent" && ask.drafts.some((draft) => draft.type === "nudge");
  const showGiveButton = ask.status === "quoted" && !charter.goodwill.autoReply;

  return (
    <article
      aria-label={`Ask: ${ask.text}`}
      className="rounded-lg border border-neutral-200 bg-white p-4 shadow-sm"
    >
      <p className="font-medium text-neutral-900">{ask.text}</p>

      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-neutral-600">
        {ask.changeOrderId ? (
          <span className="font-medium text-neutral-800">Change order {ask.changeOrderId}</span>
        ) : null}
        <span>{voteText(ask, config.k)}</span>
        {lowConfidence && (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
            Low confidence
          </span>
        )}
        <span>Rule: {ask.decision?.rule ?? "none recorded"}</span>
      </div>

      {estimate !== null && <p className="mt-1 text-sm text-neutral-800">{estimate}</p>}

      {scope.verified.length > 0 && (
        <div className="mt-2">
          <p className="text-sm font-medium text-neutral-800">Verified scope lines:</p>
          <ul className="list-disc pl-5 text-sm text-neutral-700">
            {scope.verified.map((line) => (
              <li key={`${line.clauseId ?? ""}:${line.text}`}>
                {line.text}{" "}
                <span className="text-neutral-500">
                  (origin: {line.origin ?? "unknown"}
                  {line.kind !== null ? `, ${line.kind}` : ""})
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {scope.dropped.length > 0 && (
        <div className="mt-2">
          <p className="text-sm font-medium text-neutral-800">Dropped citations:</p>
          <ul className="list-disc pl-5 text-sm text-neutral-500">
            {scope.dropped.map((quote) => (
              <li key={quote}>{quote}</li>
            ))}
          </ul>
        </div>
      )}

      {ask.manipulation.suspected && (
        <p className="mt-2 text-sm text-red-700">
          Suspected manipulation: {ask.manipulation.reason ?? "reason not recorded"}
        </p>
      )}

      {editing ? (
        <div className="mt-3">
          <label htmlFor={`edit-${ask.id}`} className="text-sm font-medium text-neutral-800">
            Edit draft
          </label>
          <textarea
            id={`edit-${ask.id}`}
            className="mt-1 w-full rounded-md border border-neutral-300 p-2 text-sm whitespace-pre-wrap"
            rows={8}
            value={editText}
            onChange={(event) => setEditText(event.target.value)}
          />
        </div>
      ) : draft ? (
        <div className="mt-3">
          <p className="text-sm font-medium text-neutral-800">Draft ({draft.type}):</p>
          <pre className="mt-1 rounded-md bg-neutral-50 p-3 text-sm whitespace-pre-wrap text-neutral-800">
            {draft.text}
          </pre>
        </div>
      ) : (
        <p className="mt-3 text-sm text-neutral-500">No draft yet.</p>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {editing ? (
          <>
            <button
              type="button"
              className={primaryButtonClass}
              disabled={busy}
              onClick={() => run(() => postAskAction(ask.id, "edit", { text: editText }))}
            >
              Approve
            </button>
            <button
              type="button"
              className={buttonClass}
              disabled={busy}
              onClick={() => setEditing(false)}
            >
              Cancel
            </button>
          </>
        ) : (
          <>
            {showApprovalActions && (
              <>
                <button
                  type="button"
                  className={primaryButtonClass}
                  disabled={busy}
                  onClick={() => run(() => postAskAction(ask.id, "approve"))}
                >
                  Approve
                </button>
                <button
                  type="button"
                  className={buttonClass}
                  disabled={busy}
                  onClick={startEditing}
                >
                  Edit
                </button>
                {!isNudgeCard ? (
                  <button
                    type="button"
                    className={buttonClass}
                    disabled={busy}
                    onClick={() => run(() => postAskAction(ask.id, "reject"))}
                  >
                    Reject
                  </button>
                ) : null}
              </>
            )}
            {showGiveButton && (
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() => run(() => postAskAction(ask.id, "give"))}
              >
                Give as no-charge
              </button>
            )}
            {ask.status === "negotiating" && (
              <>
                <button
                  type="button"
                  className={buttonClass}
                  disabled={busy}
                  onClick={() => run(() => postAskAction(ask.id, "negotiate", { option: "hold" }))}
                >
                  Hold the price
                </button>
                <button
                  type="button"
                  className={buttonClass}
                  disabled={busy}
                  onClick={() =>
                    run(() => postAskAction(ask.id, "negotiate", { option: "requote" }))
                  }
                >
                  Re-quote
                </button>
              </>
            )}
          </>
        )}
      </div>

      {ask.status === "flagged" && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={buttonClass}
            disabled={busy}
            onClick={() => run(() => postAskAction(ask.id, "resolve", { outcome: "ask" }))}
          >
            Send clarifying question
          </button>
          <button
            type="button"
            className={buttonClass}
            disabled={busy}
            onClick={() => run(() => postAskAction(ask.id, "resolve", { outcome: "included" }))}
          >
            Settle as included
          </button>
          <label htmlFor={`resolve-item-${ask.id}`} className="text-sm text-neutral-700">
            Rate-card item
          </label>
          <select
            id={`resolve-item-${ask.id}`}
            className="rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            value={resolveItem}
            onChange={(event) => setResolveItem(event.target.value)}
          >
            {charterItemEntries(charter.rateCard.items).map((item) => (
              <option key={item.key} value={item.name}>
                {item.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={buttonClass}
            disabled={busy}
            onClick={() =>
              run(() => postAskAction(ask.id, "resolve", { outcome: "quote", itemId: resolveItem }))
            }
          >
            Settle as quoted
          </button>
          <button
            type="button"
            className={buttonClass}
            disabled={busy}
            onClick={() => run(() => postAskAction(ask.id, "resolve", { outcome: "drop" }))}
          >
            Drop
          </button>
        </div>
      )}
    </article>
  );
}
