// The month-end forecast of the instance's costs, worked out in the page from the days it already has: no Cost
// Explorer request of its own (GetCostForecast would cost $0.01 more per refresh).

import type { Costs } from "./api.ts";

/**
 * The month's whole days so far (today left out, as its costs are partial), plus their daily average for every day
 * still to come, today included. Never under the month to date; undefined on the 1st, before a whole day is known.
 */
export function monthForecast(c: Pick<Costs, "month" | "days" | "total" | "updatedAt">): number | undefined {
  const today = new Date(c.updatedAt).toISOString().slice(0, 10);
  const whole = c.days.filter((d) => d.date.startsWith(c.month) && d.date < today);
  if (whole.length === 0) return undefined;
  const [y, m] = c.month.split("-").map(Number) as [number, number];
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const sum = whole.reduce((s, d) => s + d.amount, 0);
  return Math.max(c.total, sum + (sum / whole.length) * (daysInMonth - whole.length));
}
