import { useState } from "react";
import { Inbox } from "./Inbox.tsx";
import type { InboxView } from "./thread.ts";

// The Client/Owner switch is view-only: it changes which details the inbox
// reveals and fires no requests, so the session state is untouched by it.
export function App() {
  const [view, setView] = useState<InboxView>("client");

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
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col sm:max-w-3xl">
        <Inbox view={view} />
      </main>
    </div>
  );
}
