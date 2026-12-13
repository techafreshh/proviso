import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccuracyPanel } from "./AccuracyPanel.tsx";
import {
  ApiClientError,
  advanceSession,
  createSession,
  getSession,
  postMessage,
  resetSession,
  type SessionState,
} from "./api.ts";
import { LedgerPanel } from "./LedgerPanel.tsx";
import { PolicyPanel } from "./PolicyPanel.tsx";
import { ScriptedBanner } from "./ScriptedBanner.tsx";
import {
  buildThreadEntries,
  composerState,
  type DecisionEntry,
  type InboxView,
  SUGGESTED_CHIPS,
  type ThreadEntry,
} from "./thread.ts";

// The inbox: thread, suggested chips, composer, reading and error states.
// It renders server state only — amounts, scope lines and decisions arrive
// in the §10 state object and are never computed in the browser.

interface DecisionCardProps {
  entry: DecisionEntry;
  view: InboxView;
  boundaryConfirmed: boolean;
  expandedOverride: boolean | undefined;
  onToggle: (askId: string, expanded: boolean) => void;
}

function DecisionCard({
  entry,
  view,
  boundaryConfirmed,
  expandedOverride,
  onToggle,
}: DecisionCardProps) {
  if (entry.ownerOnly) {
    return (
      <article className="max-w-[85%] self-start rounded-2xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        {entry.clientNotice}
      </article>
    );
  }

  // Restricted cards open expanded in Owner view so the reason and draft are
  // visible without an extra tap; everything else expands on demand.
  const expanded = expandedOverride ?? (entry.restricted && view === "owner");

  return (
    <article className="max-w-[85%] self-start rounded-2xl border border-neutral-200 bg-white px-3 py-2.5 shadow-sm">
      <p className="text-sm text-neutral-800">{entry.text}</p>
      {entry.changeOrderId ? (
        <p className="mt-1 text-xs font-medium text-neutral-600">
          Change order {entry.changeOrderId}
        </p>
      ) : null}
      {entry.formattedPrice ? (
        <p className="mt-1 text-base font-semibold text-neutral-900">{entry.formattedPrice}</p>
      ) : null}
      {entry.estimateDetail ? (
        <p className="text-xs text-neutral-500">{entry.estimateDetail}</p>
      ) : null}
      <p className="mt-0.5 text-xs text-neutral-500">{entry.statusLabel}</p>

      {entry.scopeLines.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {entry.scopeLines.map((scope) => (
            <li
              key={`${scope.clauseId ?? ""}:${scope.line}`}
              className="rounded-lg bg-neutral-50 px-2 py-1 text-xs text-neutral-700"
            >
              {scope.clauseId ? (
                <>
                  <span className="font-medium">({scope.clauseId})</span> {scope.line}
                </>
              ) : (
                scope.line
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {entry.goodwillNote ? (
        <p className="mt-2 whitespace-pre-line text-sm text-neutral-800">{entry.goodwillNote}</p>
      ) : null}

      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => onToggle(entry.askId, !expanded)}
        className="mt-2 flex min-h-11 items-center text-xs font-medium text-neutral-600 underline-offset-2 hover:underline"
      >
        {expanded ? "Hide details" : "Show details"}
      </button>

      {expanded ? (
        <div className="space-y-1.5 border-t border-neutral-100 pt-2 text-xs text-neutral-600">
          {entry.rule ? <p>Rule {entry.rule}</p> : null}
          {entry.voteLabel ? <p>{entry.voteLabel}</p> : null}
          <p>
            {entry.askKind} · {entry.askClass} · {entry.confidenceLabel}
          </p>
          {entry.manipulationReason ? (
            <p>
              <span className="font-medium">Flag reason:</span> {entry.manipulationReason}
            </p>
          ) : null}
          {entry.scopeLines.length === 0 && boundaryConfirmed ? (
            <p>No verified scope line — rests on the confirmed scope boundary.</p>
          ) : null}
          {entry.scopeLines.map((scope) => (
            <p key={`detail-${scope.clauseId ?? ""}:${scope.line}`}>
              {scope.clauseId ? `(${scope.clauseId}) ` : ""}
              {scope.kind ?? ""} · {scope.origin ?? ""} · {scope.line}
            </p>
          ))}
          {entry.droppedCitations.length > 0 ? (
            <div>
              <p className="font-medium">Dropped citations:</p>
              <ul className="list-inside list-disc">
                {entry.droppedCitations.map((quote) => (
                  <li key={quote}>{quote}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {entry.drafts.map((draft) => (
            <p key={draft.type} className="whitespace-pre-line pt-1 text-neutral-800">
              {draft.text}
            </p>
          ))}
        </div>
      ) : null}
    </article>
  );
}

function ThreadRow({
  entry,
  view,
  boundaryConfirmed,
  expandedOverride,
  onToggle,
}: {
  entry: ThreadEntry;
  view: InboxView;
  boundaryConfirmed: boolean;
  expandedOverride: boolean | undefined;
  onToggle: (askId: string, expanded: boolean) => void;
}) {
  if (entry.kind === "client") {
    return (
      <div className="max-w-[85%] self-end rounded-2xl bg-neutral-900 px-3 py-2 text-sm text-white">
        {entry.text}
      </div>
    );
  }
  if (entry.kind === "sent") {
    return (
      <div className="max-w-[85%] self-start whitespace-pre-line rounded-2xl border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-800 shadow-sm">
        {entry.text}
      </div>
    );
  }
  return (
    <DecisionCard
      entry={entry}
      view={view}
      boundaryConfirmed={boundaryConfirmed}
      expandedOverride={expandedOverride}
      onToggle={onToggle}
    />
  );
}

export function Inbox({ view }: { view: InboxView }) {
  const [state, setState] = useState<SessionState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [composerText, setComposerText] = useState("");
  const [pending, setPending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [advancing, setAdvancing] = useState(false);
  const [advanceError, setAdvanceError] = useState<string | null>(null);
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const threadRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      let fresh: SessionState;
      try {
        fresh = await getSession();
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 404) {
          fresh = await createSession();
        } else {
          throw err;
        }
      }
      setState(fresh);
    } catch (err) {
      setLoadError(
        err instanceof ApiClientError
          ? err.message
          : "Could not load this conversation. Please try again.",
      );
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const entries = useMemo(() => (state ? buildThreadEntries(state, view) : []), [state, view]);

  useEffect(() => {
    const node = threadRef.current;
    const stickToBottom = pending || state !== null;
    if (node && stickToBottom) {
      node.scrollTop = node.scrollHeight;
    }
  }, [state, pending]);

  const composer = composerState(composerText);

  async function send(text: string, source: "composer" | "chip") {
    // Never start a send while a reset or advance is in flight (or vice
    // versa in handleReset/handleAdvance): the later response would
    // overwrite the earlier one with stale state.
    if (pending || resetting || advancing) {
      return;
    }
    setPending(true);
    setSendError(null);
    try {
      const fresh = await postMessage(text);
      setState(fresh);
      // Only a successful composer send clears the text; on failure the
      // typed message stays exactly as it was so nothing is lost.
      if (source === "composer") {
        setComposerText("");
      }
    } catch (err) {
      setSendError(
        err instanceof ApiClientError ? err.message : "Something went wrong. Please try again.",
      );
    } finally {
      setPending(false);
    }
  }

  async function handleReset() {
    if (resetting || pending || advancing) {
      return;
    }
    setResetting(true);
    setResetError(null);
    try {
      const fresh = await resetSession();
      setState(fresh);
      setComposerText("");
      setSendError(null);
      setAdvanceError(null);
      setExpandedOverrides({});
    } catch (err) {
      setResetError(
        err instanceof ApiClientError ? err.message : "Something went wrong. Please try again.",
      );
    } finally {
      setResetting(false);
    }
  }

  async function handleAdvance() {
    if (advancing || resetting || pending) {
      return;
    }
    setAdvancing(true);
    setAdvanceError(null);
    try {
      setState(await advanceSession(3));
    } catch (err) {
      setAdvanceError(
        err instanceof ApiClientError ? err.message : "Something went wrong. Please try again.",
      );
    } finally {
      setAdvancing(false);
    }
  }

  if (!state) {
    return (
      <div className="flex min-h-[40dvh] flex-col items-center justify-center gap-3 px-6 text-center">
        {loadError ? (
          <>
            <p role="alert" className="text-sm text-red-700">
              {loadError}
            </p>
            <button
              type="button"
              onClick={() => void load()}
              className="min-h-11 rounded-full bg-neutral-900 px-5 text-sm font-medium text-white"
            >
              Retry
            </button>
          </>
        ) : (
          <p className="text-sm text-neutral-500">Loading…</p>
        )}
      </div>
    );
  }

  return (
    <section className="flex flex-1 flex-col">
      <div className="px-3 pt-3">
        <ScriptedBanner backend={state.backend} />
      </div>
      <div
        ref={threadRef}
        className="flex h-[58dvh] shrink-0 flex-col gap-2 overflow-y-auto px-3 py-3"
        role="log"
        aria-label="Conversation"
      >
        {entries.map((entry) => (
          <ThreadRow
            key={entry.key}
            entry={entry}
            view={view}
            boundaryConfirmed={state.charter.boundaryConfirmed}
            expandedOverride={
              entry.kind === "decision" ? expandedOverrides[entry.askId] : undefined
            }
            onToggle={(askId, expanded) =>
              setExpandedOverrides((prev) => ({ ...prev, [askId]: expanded }))
            }
          />
        ))}
        {pending ? (
          <div className="max-w-[85%] self-start rounded-2xl border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-500 shadow-sm">
            reading…
          </div>
        ) : null}
      </div>

      <div className="border-t border-neutral-200 bg-white px-3 pt-2 pb-safe">
        <div className="mb-2 flex flex-wrap gap-2">
          {SUGGESTED_CHIPS.map((chip) => (
            <button
              key={chip}
              type="button"
              disabled={pending || resetting || advancing}
              onClick={() => void send(chip, "chip")}
              className="min-h-11 rounded-full border border-neutral-300 bg-white px-3 text-sm text-neutral-800 disabled:opacity-50"
            >
              {chip}
            </button>
          ))}
        </div>

        {sendError ? (
          <p role="alert" className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {sendError}
          </p>
        ) : null}

        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (composer.canSubmit && !pending && !resetting && !advancing) {
              void send(composerText, "composer");
            }
          }}
        >
          <div className="min-w-0 flex-1">
            <label htmlFor="proviso-composer" className="sr-only">
              Message
            </label>
            <textarea
              id="proviso-composer"
              value={composerText}
              disabled={pending || resetting || advancing}
              onChange={(event) => setComposerText(event.target.value)}
              placeholder="Ask for something new…"
              rows={2}
              className="w-full resize-none rounded-2xl border border-neutral-300 px-3 py-2 text-base text-neutral-900 placeholder:text-neutral-400 disabled:opacity-50"
            />
            <div className="mt-1 flex items-center justify-between gap-2">
              {composer.limitMessage ? (
                <p className="text-xs font-medium text-red-700">{composer.limitMessage}</p>
              ) : (
                <span />
              )}
              <span
                className={
                  composer.overLimit
                    ? "text-xs font-medium text-red-700"
                    : "text-xs text-neutral-400"
                }
              >
                {composer.counterLabel}
              </span>
            </div>
          </div>
          <button
            type="submit"
            disabled={pending || resetting || advancing || !composer.canSubmit}
            className="min-h-11 min-w-11 rounded-full bg-neutral-900 px-4 text-sm font-medium text-white disabled:opacity-40"
          >
            Send
          </button>
        </form>
      </div>

      <div className="space-y-6 border-t border-neutral-200 bg-white px-3 py-4">
        <LedgerPanel
          state={state}
          onReset={() => void handleReset()}
          resetting={resetting}
          pending={pending || advancing}
          resetError={resetError}
          onAdvance={() => void handleAdvance()}
          advancing={advancing}
          advanceError={advanceError}
        />
        <PolicyPanel state={state} />
        <AccuracyPanel />
      </div>
    </section>
  );
}
