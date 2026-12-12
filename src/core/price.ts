import type { Charter, Estimate, EstimateItem } from "./schemas.ts";
import { normaliseText } from "./verify.ts";

export const MIN_MODEL_HOURS = 0.25;
export const MAX_MODEL_HOURS = 80;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clampModelHours(hoursGuess: number | null): number {
  if (hoursGuess === null || !Number.isFinite(hoursGuess)) {
    return MIN_MODEL_HOURS;
  }
  return Math.min(MAX_MODEL_HOURS, Math.max(MIN_MODEL_HOURS, hoursGuess));
}

// Pricing is computed, never suggested: a whole-name rate-card match after
// normalisation uses charter hours, anything else uses the clamped model guess.
export function priceEstimate(
  input: { askText: string; rateCardItems: string[]; hoursGuess: number | null },
  charter: Charter,
): Estimate {
  const hourlyRate = charter.rateCard.hourlyRate;
  const items: EstimateItem[] = [];

  if (input.rateCardItems.length === 0) {
    const hours = clampModelHours(input.hoursGuess);
    items.push({ name: input.askText, hours, price: round2(hours * hourlyRate), basis: "model" });
  } else {
    for (const requested of input.rateCardItems) {
      const needle = normaliseText(requested);
      const match =
        needle.length > 0
          ? charter.rateCard.items.find((item) => normaliseText(item.name) === needle)
          : undefined;
      if (match !== undefined) {
        items.push({
          name: match.name,
          hours: match.hours,
          price: round2(match.hours * hourlyRate),
          basis: "rate_card",
        });
      } else {
        const hours = clampModelHours(input.hoursGuess);
        items.push({ name: requested, hours, price: round2(hours * hourlyRate), basis: "model" });
      }
    }
  }

  const hours = round2(items.reduce((sum, item) => sum + item.hours, 0));
  const price = round2(items.reduce((sum, item) => sum + item.price, 0));
  const basis = items.every((item) => item.basis === "rate_card") ? "rate_card" : "model";
  return { items, hours, price, basis };
}
