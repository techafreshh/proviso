import { useCallback, useEffect, useState } from "react";
import { type AccuracyPayload, ApiClientError, getAccuracy } from "./api.ts";
import { accuracyDisagreement, accuracyGateLabel, accuracyMetricLabel } from "./panels.ts";
import { formatSimulatedTime } from "./thread.ts";

// Accuracy panel: figures arrive recomputed by GET /api/accuracy from the
// per-item results; this component renders nothing numeric of its own, so
// a missing run file shows the server's 503 state and never a typed-in
// number.

export function AccuracyPanel() {
  const [payload, setPayload] = useState<AccuracyPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const fresh = await getAccuracy();
      setPayload(fresh);
    } catch (err) {
      setPayload(null);
      setError(
        err instanceof ApiClientError ? err.message : "Accuracy results are not available yet.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const retry = useCallback(() => {
    void load();
  }, [load]);

  return (
    <section aria-label="Accuracy">
      <h2 className="text-base font-semibold text-neutral-900">Accuracy</h2>

      {loading && !payload ? (
        <p className="mt-1 text-sm text-neutral-500">Loading accuracy…</p>
      ) : null}

      {error && !payload ? (
        <div className="mt-2">
          <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
          <button
            type="button"
            onClick={retry}
            className="mt-2 min-h-11 rounded-full bg-neutral-900 px-5 text-sm font-medium text-white"
          >
            Retry
          </button>
        </div>
      ) : null}

      {payload ? <AccuracyBody payload={payload} /> : null}
    </section>
  );
}

function AccuracyBody({ payload }: { payload: AccuracyPayload }) {
  const metrics = payload.metrics;
  const disagreement = accuracyDisagreement(payload);

  return (
    <div className="mt-2">
      {disagreement ? (
        <div role="alert" className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p>Stored metrics disagree with the recomputed metrics</p>
          {disagreement.stored ? (
            <p className="mt-1 text-xs">
              {`Stored class accuracy ${accuracyMetricLabel(disagreement.stored.class_accuracy)}`}
            </p>
          ) : null}
          <p className="text-xs">
            {`Recomputed class accuracy ${accuracyMetricLabel(disagreement.recomputed.class_accuracy)}`}
          </p>
        </div>
      ) : null}

      <dl className="space-y-1.5 text-sm text-neutral-800">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="font-medium">Class accuracy</dt>
          <dd className="text-base font-semibold text-neutral-900">
            {accuracyMetricLabel(metrics.class_accuracy)}
          </dd>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="font-medium">Clause match rate</dt>
          <dd>{accuracyMetricLabel(metrics.clause_match_rate)}</dd>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="font-medium">Price within 35%</dt>
          <dd>{accuracyMetricLabel(metrics.price_within_35pct)}</dd>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="font-medium">Model</dt>
          <dd>{payload.model ?? "—"}</dd>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="font-medium">k</dt>
          <dd>{payload.k !== undefined ? `k = ${payload.k}` : "—"}</dd>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="font-medium">Item count</dt>
          <dd>{payload.itemCount ?? metrics.n}</dd>
        </div>
        {payload.heldoutItemCount !== undefined ? (
          <div className="flex flex-wrap items-baseline gap-x-2">
            <dt className="font-medium">Held-out items</dt>
            <dd>{payload.heldoutItemCount}</dd>
          </div>
        ) : null}
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="font-medium">Run time</dt>
          <dd>
            {payload.startedAt ? (
              <time dateTime={payload.startedAt}>{formatSimulatedTime(payload.startedAt)}</time>
            ) : (
              "—"
            )}
          </dd>
        </div>
        {payload.split ? (
          <div className="flex flex-wrap items-baseline gap-x-2">
            <dt className="font-medium">Split</dt>
            <dd>{payload.split}</dd>
          </div>
        ) : null}
        <div className="flex flex-wrap items-baseline gap-x-2">
          <dt className="font-medium">Gate mode</dt>
          <dd>{accuracyGateLabel(payload)}</dd>
        </div>
      </dl>

      {payload.disclosure ? (
        <p className="mt-3 text-xs text-neutral-700">{payload.disclosure}</p>
      ) : null}

      <p className="mt-3 text-xs font-medium text-neutral-600">Reproduce it</p>
      <ul className="mt-1 space-y-1 text-xs text-neutral-700">
        <li>
          <code>npx proviso eval --split heldout</code>
        </li>
        <li>
          <code>npx proviso score eval/last_run.json</code>
        </li>
      </ul>
    </div>
  );
}
