import { describe, expect, it } from "vitest";
import { monthForecast } from "../../src/costsForecast.ts";

const days = (amounts: number[]) => amounts.map((amount, i) => ({ date: `2026-11-0${i + 1}`, amount, estimated: false }));
const at = (date: string) => Date.parse(`${date}T10:00:00Z`);

describe("month-end forecast", () => {
  it("adds the whole days' average for every day left, today included", () => {
    // 1 + 2 + 3 = 6 over 3 whole days, so 2 a day for the 27 days left of November's 30.
    const c = { month: "2026-11", days: days([1, 2, 3, 0.1]), total: 6.1, updatedAt: at("2026-11-04") };
    expect(monthForecast(c)).toBeCloseTo(6 + 2 * 27);
  });

  it("knows nothing on the 1st", () => {
    expect(monthForecast({ month: "2026-11", days: days([0.3]), total: 0.3, updatedAt: at("2026-11-01") })).toBeUndefined();
  });

  it("is never under the month to date", () => {
    // A stopped instance's last day: the whole days cost nothing, today did.
    const c = { month: "2026-11", days: days([0, 0, 5]), total: 5, updatedAt: at("2026-11-03") };
    expect(monthForecast(c)).toBe(5);
  });

  it("counts February's 28 days", () => {
    const c = { month: "2027-02", days: [{ date: "2027-02-01", amount: 1, estimated: false }], total: 1, updatedAt: at("2027-02-02") };
    expect(monthForecast(c)).toBeCloseTo(28);
  });
});
