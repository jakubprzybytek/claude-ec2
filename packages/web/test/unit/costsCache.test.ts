import { describe, expect, it } from "vitest";
import type { Costs, MonthsCosts } from "../../src/api.ts";
import { COSTS_FRESH_MS, costsFresh, MONTHS_FRESH_MS, monthsFresh } from "../../src/costsCache.ts";

const NOW = Date.parse("2026-11-25T20:00:00Z");
const costs: Costs = {
  month: "2026-11",
  currency: "USD",
  total: 7.5,
  parts: [{ name: "Disk", amount: 2 }],
  days: [],
  updatedAt: NOW,
};

describe("saved costs answer", () => {
  it("is used while under the fresh time", () => {
    expect(costsFresh({ data: costs, at: NOW - COSTS_FRESH_MS + 1000 }, NOW)).toBe(true);
    expect(costsFresh({ data: costs, at: NOW - COSTS_FRESH_MS }, NOW)).toBe(false);
  });

  it("is asked again in a new month", () => {
    expect(costsFresh({ data: costs, at: NOW - 60_000 }, Date.parse("2026-12-01T00:00:30Z"))).toBe(false);
  });

  it("is not kept when it was a note or lacks fields the card reads", () => {
    expect(costsFresh({ data: { unavailable: "no access" }, at: NOW }, NOW)).toBe(false);
    const { parts: _parts, ...old } = costs;
    expect(costsFresh({ data: old as Costs, at: NOW }, NOW)).toBe(false);
  });
});

describe("saved previous months", () => {
  const months: MonthsCosts = { currency: "USD", months: [{ month: "2026-10", amount: 2, estimated: false }], updatedAt: NOW };

  it("is used for a day", () => {
    expect(monthsFresh({ data: months, at: NOW - 3600_000 }, NOW)).toBe(true);
    expect(monthsFresh({ data: months, at: NOW - MONTHS_FRESH_MS }, NOW)).toBe(false);
  });

  it("is asked again in a new month, and not kept when it was a note", () => {
    expect(monthsFresh({ data: months, at: NOW }, Date.parse("2026-12-01T00:00:30Z"))).toBe(false);
    expect(monthsFresh({ data: { unavailable: "no access" }, at: NOW }, NOW)).toBe(false);
  });
});
