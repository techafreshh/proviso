import { describe, expect, it } from "vitest";
import { advanceDays, isNewMonth, monthKey } from "../src/core/time.ts";

describe("monthKey", () => {
  it("returns the UTC YYYY-MM month", () => {
    expect(monthKey("2026-01-13T09:12:00Z")).toBe("2026-01");
    expect(monthKey("2026-12-31T23:59:59Z")).toBe("2026-12");
  });

  it("uses UTC, not the offset's local month", () => {
    // 00:30 at +02:00 is still the previous month in UTC.
    expect(monthKey("2026-01-01T00:30:00+02:00")).toBe("2025-12");
  });

  it("throws RangeError on an invalid timestamp", () => {
    expect(() => monthKey("not-a-date")).toThrow(RangeError);
    expect(() => monthKey("")).toThrow(RangeError);
  });
});

describe("advanceDays", () => {
  it("advances within a month and by zero days", () => {
    expect(advanceDays("2026-01-13T09:12:00Z", 3)).toBe("2026-01-16T09:12:00.000Z");
    expect(advanceDays("2026-01-13T09:12:00Z", 0)).toBe("2026-01-13T09:12:00.000Z");
  });

  it("advances across month and year boundaries", () => {
    expect(advanceDays("2026-01-30T00:00:00Z", 3)).toBe("2026-02-02T00:00:00.000Z");
    expect(advanceDays("2026-12-30T00:00:00Z", 3)).toBe("2027-01-02T00:00:00.000Z");
  });

  it("handles leap and non-leap Februaries", () => {
    expect(advanceDays("2024-02-28T00:00:00Z", 1)).toBe("2024-02-29T00:00:00.000Z");
    expect(advanceDays("2023-02-28T00:00:00Z", 1)).toBe("2023-03-01T00:00:00.000Z");
  });

  it("throws RangeError on negative or non-finite days and invalid timestamps", () => {
    expect(() => advanceDays("2026-01-01T00:00:00Z", -1)).toThrow(RangeError);
    expect(() => advanceDays("2026-01-01T00:00:00Z", Number.NaN)).toThrow(RangeError);
    expect(() => advanceDays("2026-01-01T00:00:00Z", Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => advanceDays("bogus", 1)).toThrow(RangeError);
  });
});

describe("isNewMonth", () => {
  it("detects month changes including year rollover", () => {
    expect(isNewMonth("2026-01-01T00:00:00Z", "2026-01-31T00:00:00Z")).toBe(false);
    expect(isNewMonth("2026-01-31T00:00:00Z", "2026-02-01T00:00:00Z")).toBe(true);
    expect(isNewMonth("2026-12-31T00:00:00Z", "2027-01-01T00:00:00Z")).toBe(true);
  });
});
