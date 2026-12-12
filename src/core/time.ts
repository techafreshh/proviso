// Simulated-clock helpers. UTC-only calendar math: no local-time surprises,
// so a month boundary means the same month everywhere.

function parseIso(iso: string): Date {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`Invalid ISO timestamp: ${iso}`);
  }
  return date;
}

export function monthKey(iso: string): string {
  const date = parseIso(iso);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

export function advanceDays(iso: string, days: number): string {
  if (!Number.isFinite(days) || days < 0) {
    throw new RangeError(`days must be a finite number >= 0, got ${days}`);
  }
  const date = parseIso(iso);
  return new Date(date.getTime() + days * 86_400_000).toISOString();
}

export function isNewMonth(previousIso: string, nextIso: string): boolean {
  return monthKey(previousIso) !== monthKey(nextIso);
}
