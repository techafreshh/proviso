import { scriptedBanner } from "./panels.ts";

// Persistent scripted-mode notice: renders nothing on the live backend.
export function ScriptedBanner({ backend }: { backend: "live" | "fake" }) {
  const text = scriptedBanner(backend);
  if (text === null) {
    return null;
  }
  return (
    <p
      role="status"
      className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
    >
      {text}
    </p>
  );
}
