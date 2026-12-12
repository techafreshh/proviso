import { useEffect, useState } from "react";
import type { Charter } from "../core/schemas.ts";
import { patchCharterRequest, type SessionState } from "./api.ts";
import { buildCharterPatch, charterItemEntries, charterSettingsKey } from "./lib.ts";

// Charter panel (PRD F16): clauses with source lines and verification marks,
// plus the editable settings — hourly rate, rate-card item hours, goodwill
// hours per month, per-ask cap and the auto-reply switch. Clauses, item names
// and currency are not editable here.

interface CharterPanelProps {
  state: SessionState;
  onState: (next: SessionState) => void;
}

function parseNonNegative(text: string): number | null {
  const value = Number(text);
  return text.trim() !== "" && Number.isFinite(value) && value >= 0 ? value : null;
}

export function CharterPanel({ state, onState }: CharterPanelProps) {
  const { charter } = state;
  const [hourlyRate, setHourlyRate] = useState(String(charter.rateCard.hourlyRate));
  // Item hours are keyed by index, not name: names may repeat or contain
  // characters that are invalid in DOM ids.
  const [itemHours, setItemHours] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      charter.rateCard.items.map((item, index) => [String(index), String(item.hours)]),
    ),
  );
  const [goodwillHours, setGoodwillHours] = useState(String(charter.goodwill.hoursPerMonth));
  const [perAskCap, setPerAskCap] = useState(String(charter.goodwill.perItemCapHours));
  const [autoReply, setAutoReply] = useState(charter.goodwill.autoReply);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Resync only when the serialized settings actually change. Keying on the
  // charter object would reset in-progress edits on every state replacement
  // (each owner-desk action returns a freshly parsed charter).
  const settingsKey = charterSettingsKey(charter);
  useEffect(() => {
    const parsed = JSON.parse(settingsKey) as {
      rateCard: Charter["rateCard"];
      goodwill: Charter["goodwill"];
    };
    setHourlyRate(String(parsed.rateCard.hourlyRate));
    setItemHours(
      Object.fromEntries(
        parsed.rateCard.items.map((item, index) => [String(index), String(item.hours)]),
      ),
    );
    setGoodwillHours(String(parsed.goodwill.hoursPerMonth));
    setPerAskCap(String(parsed.goodwill.perItemCapHours));
    setAutoReply(parsed.goodwill.autoReply);
    setError(null);
  }, [settingsKey]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const parsedRate = parseNonNegative(hourlyRate);
    const parsedGoodwill = parseNonNegative(goodwillHours);
    const parsedCap = parseNonNegative(perAskCap);
    const parsedItems = charter.rateCard.items.map((item, index) => ({
      name: item.name,
      hours: parseNonNegative(itemHours[String(index)] ?? ""),
    }));
    if (
      parsedRate === null ||
      parsedGoodwill === null ||
      parsedCap === null ||
      parsedItems.some((item) => item.hours === null)
    ) {
      setError("Enter a valid non-negative number for every setting.");
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const next = await patchCharterRequest(
        buildCharterPatch({
          hourlyRate: parsedRate,
          items: parsedItems.map((item) => ({
            name: item.name,
            hours: item.hours as number,
          })),
          goodwillHoursPerMonth: parsedGoodwill,
          perItemCapHours: parsedCap,
          autoReply,
        }),
      );
      onState(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The charter could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  const inputClass =
    "mt-1 w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm disabled:opacity-50";
  const itemEntries = charterItemEntries(charter.rateCard.items);

  return (
    <section aria-label="Charter" className="flex flex-col gap-6">
      <div>
        <h2 className="text-xl font-semibold text-neutral-900">Charter</h2>
        <p className="text-sm text-neutral-600">
          Prepares a human decision — it does not replace reading the contract.
        </p>
      </div>

      <BoundaryCallout charter={charter} />

      <div>
        <h3 className="mb-2 text-base font-semibold text-neutral-900">Clauses</h3>
        <ul className="flex flex-col gap-3">
          {charter.clauses.map((clause) => (
            <li
              key={clause.id}
              className="rounded-lg border border-neutral-200 bg-white p-3 shadow-sm"
            >
              <p className="text-sm font-medium text-neutral-900">{clause.text}</p>
              <p className="mt-1 text-sm text-neutral-600">
                Kind: {clause.kind} · Origin: {clause.origin}
              </p>
              <p className="text-sm text-neutral-600">
                Source line: {clause.sourceQuote ?? "No source line recorded"}
              </p>
              <p className="text-sm text-neutral-600">
                {clause.verified ? "✓ Verified" : "Not verified"}
              </p>
            </li>
          ))}
        </ul>
      </div>

      <form onSubmit={save} className="flex flex-col gap-4" noValidate>
        <h3 className="text-base font-semibold text-neutral-900">Settings</h3>
        {error !== null && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
            {error}
          </p>
        )}
        <div>
          <label htmlFor="charter-hourly-rate" className="text-sm font-medium text-neutral-800">
            Hourly rate
          </label>
          <input
            id="charter-hourly-rate"
            type="number"
            step="any"
            min="0"
            className={inputClass}
            value={hourlyRate}
            onChange={(event) => setHourlyRate(event.target.value)}
          />
        </div>

        <div className="flex flex-col gap-3">
          <p className="text-sm font-medium text-neutral-800">Rate-card item hours</p>
          {itemEntries.map((item) => (
            <div key={item.key}>
              <label htmlFor={`charter-item-${item.position}`} className="text-sm text-neutral-700">
                {item.name} hours
              </label>
              <input
                id={`charter-item-${item.position}`}
                type="number"
                step="any"
                min="0"
                className={inputClass}
                value={itemHours[item.position] ?? ""}
                onChange={(event) =>
                  setItemHours((prev) => ({ ...prev, [item.position]: event.target.value }))
                }
              />
            </div>
          ))}
        </div>

        <div>
          <label htmlFor="charter-goodwill-hours" className="text-sm font-medium text-neutral-800">
            Goodwill hours per month
          </label>
          <input
            id="charter-goodwill-hours"
            type="number"
            step="any"
            min="0"
            className={inputClass}
            value={goodwillHours}
            onChange={(event) => setGoodwillHours(event.target.value)}
          />
        </div>

        <div>
          <label htmlFor="charter-per-ask-cap" className="text-sm font-medium text-neutral-800">
            Per-ask cap (hours)
          </label>
          <input
            id="charter-per-ask-cap"
            type="number"
            step="any"
            min="0"
            className={inputClass}
            value={perAskCap}
            onChange={(event) => setPerAskCap(event.target.value)}
          />
        </div>

        <label className="flex items-center gap-2 text-sm font-medium text-neutral-800">
          <input
            type="checkbox"
            className="h-4 w-4"
            checked={autoReply}
            onChange={(event) => setAutoReply(event.target.checked)}
          />
          Auto-reply
        </label>

        <button
          type="submit"
          disabled={saving}
          className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
        >
          Save charter settings
        </button>
      </form>
    </section>
  );
}

function BoundaryCallout({ charter }: { charter: Charter }) {
  const boundaryClauses = charter.clauses.filter((clause) => clause.kind === "boundary");
  return (
    <div className="rounded-lg border border-neutral-200 bg-white p-3 shadow-sm">
      <h3 className="text-base font-semibold text-neutral-900">Scope boundary</h3>
      {boundaryClauses.length === 0 ? (
        <p className="mt-1 text-sm text-neutral-600">No boundary clause recorded.</p>
      ) : (
        boundaryClauses.map((clause) => (
          <div key={clause.id} className="mt-1">
            <p className="text-sm text-neutral-800">{clause.text}</p>
            <p className="text-sm text-neutral-600">
              Origin: {clause.origin} · {clause.verified ? "✓ Verified" : "Not verified"}
            </p>
          </div>
        ))
      )}
      <p className="mt-1 text-sm text-neutral-600">
        {charter.boundaryConfirmed ? "Boundary confirmed" : "Boundary not yet confirmed"}
      </p>
    </div>
  );
}
