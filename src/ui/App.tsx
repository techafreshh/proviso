import { useEffect, useState } from "react";
import { AccuracyPanel } from "./AccuracyPanel.tsx";
import { advanceSession, loadState, resetSession, type SessionState } from "./api.ts";
import { CharterPanel } from "./CharterPanel.tsx";
import { Inbox } from "./Inbox.tsx";
import { LedgerPanel } from "./LedgerPanel.tsx";
import { OwnerDesk } from "./OwnerDesk.tsx";
import { PolicyPanel } from "./PolicyPanel.tsx";
import { ScriptedBanner } from "./ScriptedBanner.tsx";

// Host: the Client/Owner switch, the owner surfaces (desk + charter panel),
// and the inbox. Entering the owner view reloads the §10 state, and the
// inbox reloads on mount, so a decision made on one side is visible on the
// other without either side inventing fields. The ledger, policy and
// accuracy panels render in the owner view here and inside the inbox on
// the client view, so they stay reachable from either side.

type View = "client" | "owner";

export function App() {
  const [state, setState] = useState<SessionState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<View>("owner");
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [advancing, setAdvancing] = useState(false);
  const [advanceError, setAdvanceError] = useState<string | null>(null);

  useEffect(() => {
    if (view !== "owner") {
      return;
    }
    let cancelled = false;
    loadState()
      .then((next) => {
        if (!cancelled) {
          setState(next);
          setLoadError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : "The session could not be loaded.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [view]);

  async function handleReset() {
    if (resetting || advancing) {
      return;
    }
    setResetting(true);
    setResetError(null);
    try {
      setState(await resetSession());
    } catch (err: unknown) {
      setResetError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setResetting(false);
    }
  }

  async function handleAdvance() {
    if (advancing || resetting) {
      return;
    }
    setAdvancing(true);
    setAdvanceError(null);
    try {
      setState(await advanceSession(3));
    } catch (err: unknown) {
      setAdvanceError(
        err instanceof Error ? err.message : "Something went wrong. Please try again.",
      );
    } finally {
      setAdvancing(false);
    }
  }

  return (
    <div className="flex min-h-dvh flex-col bg-neutral-50">
      <header className="sticky top-0 z-10 border-b border-neutral-200 bg-white">
        <div className="mx-auto flex w-full max-w-md items-center justify-between px-3 py-2 sm:max-w-3xl">
          <h1 className="text-base font-semibold tracking-tight text-neutral-900">Proviso</h1>
          <fieldset className="flex rounded-full border border-neutral-300 p-0.5">
            <legend className="sr-only">View</legend>
            <button
              type="button"
              aria-pressed={view === "client"}
              onClick={() => setView("client")}
              className={
                view === "client"
                  ? "min-h-11 rounded-full bg-neutral-900 px-4 text-sm font-medium text-white"
                  : "min-h-11 rounded-full px-4 text-sm font-medium text-neutral-700"
              }
            >
              Client
            </button>
            <button
              type="button"
              aria-pressed={view === "owner"}
              onClick={() => setView("owner")}
              className={
                view === "owner"
                  ? "min-h-11 rounded-full bg-neutral-900 px-4 text-sm font-medium text-white"
                  : "min-h-11 rounded-full px-4 text-sm font-medium text-neutral-700"
              }
            >
              Owner
            </button>
          </fieldset>
        </div>
      </header>

      {view === "client" ? (
        <main className="mx-auto flex w-full max-w-md flex-1 flex-col sm:max-w-3xl">
          <Inbox view="client" />
        </main>
      ) : (
        <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-6 px-3 py-4 sm:max-w-3xl">
          {state ? <ScriptedBanner backend={state.backend} /> : null}
          <p className="text-sm text-neutral-600">
            Prepares a human decision — it does not replace reading the contract.
          </p>
          {loadError !== null && state === null ? (
            <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
              {loadError}
            </p>
          ) : state === null ? (
            <p className="text-sm text-neutral-600">Loading…</p>
          ) : (
            <>
              <OwnerDesk state={state} onState={setState} />
              <CharterPanel key={state.session.id} state={state} onState={setState} />
              <LedgerPanel
                state={state}
                onReset={() => void handleReset()}
                resetting={resetting}
                pending={advancing}
                resetError={resetError}
                onAdvance={() => void handleAdvance()}
                advancing={advancing}
                advanceError={advanceError}
              />
              <PolicyPanel state={state} />
              <AccuracyPanel />
            </>
          )}
        </main>
      )}
    </div>
  );
}
