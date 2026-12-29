import { useState } from "react";
import type { Costs, CostsAnswer, MonthsCosts, MonthsCostsAnswer } from "./api.ts";
import { monthForecast } from "./costsForecast.ts";
import { time } from "./format.ts";
import { CardHeader, Skeleton } from "./ui.tsx";
import type { Polled } from "./usePoll.ts";

/** The Claude Code instance's costs (Cost Explorer): this month to date, by part and by day; each month's total, this one with its forecast. */
export function CostsCard({ costs: polled, months }: { costs: Polled<CostsAnswer>; months: Polled<MonthsCostsAnswer> }) {
  const { data, error } = polled;
  const c = data && "unavailable" in data ? undefined : data;
  const unavailable = data && "unavailable" in data ? data.unavailable : undefined;
  const [hover, setHover] = useState<number>();

  const money = (n: number) => new Intl.NumberFormat(undefined, { style: "currency", currency: c?.currency ?? "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
  const monthName = c ? new Date(`${c.month}-01T00:00:00Z`).toLocaleDateString([], { month: "long", year: "numeric", timeZone: "UTC" }) : "";
  const dayName = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString([], { day: "numeric", month: "short", timeZone: "UTC" });

  return (
    <section className={`card${polled.stale ? " stale" : ""}`} data-testid="costs-card" aria-busy={polled.loading}>
      <CardHeader title={c ? `Claude Code instance · ${monthName}` : "Claude Code instance costs"} polled={polled} />
      {/* Secondary to the instance: a failure here is a note, not an alarm (e.g. no Cost Explorer access yet). */}
      {error && <p className="muted small" data-testid="costs-error">{error}</p>}
      {unavailable && !error && (
        <p className="muted small" data-testid="costs-unavailable">
          {unavailable}
        </p>
      )}
      {!data && !error && <Skeleton lines={4} label="Loading the costs" />}
      {c && (
        <>
          <div className="figures">
            <div>
              <div className="muted small">Month to date</div>
              <div className="figure" data-testid="costs-total">
                {money(c.total)}
              </div>
            </div>
          </div>

          <DailyBars days={c.days} money={money} dayName={dayName} hover={hover} setHover={setHover} />

          <table className="services" data-testid="costs-parts">
            <caption className="sr-only">The instance's costs by part, month to date</caption>
            <thead className="sr-only">
              <tr>
                <th>Part</th>
                <th>Cost</th>
              </tr>
            </thead>
            <tbody>
              {c.parts.map((p) => (
                <tr key={p.name}>
                  <td>
                    <span className="service-name">{p.name}</span>
                    <span className="share" aria-hidden="true">
                      <span style={{ width: `${c.total > 0 ? Math.max(1, (p.amount / c.total) * 100) : 0}%` }} />
                    </span>
                  </td>
                  <td className="amount">{money(p.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">
            Everything tagged as the instance's (running time, disk, public IPv4 address, data transfer), before tax; today's costs are
            partial. Cost Explorer, as of {time(c.updatedAt / 1000)}.
          </p>
        </>
      )}
      <ByMonth current={c} previous={months.data && "months" in months.data ? months.data : undefined} money={money} />
    </section>
  );
}

/** Daily costs as bars: one series, so no legend; hover, focus or tap a bar for its value. */
function DailyBars({
  days,
  money,
  dayName,
  hover,
  setHover,
}: {
  days: Costs["days"];
  money: (n: number) => string;
  dayName: (d: string) => string;
  hover: number | undefined;
  setHover: (i: number | undefined) => void;
}) {
  if (days.length === 0) return null;
  const max = Math.max(...days.map((d) => d.amount), 0.01);
  const shown = hover !== undefined ? days[hover] : undefined;
  return (
    <figure className="daily" onMouseLeave={() => setHover(undefined)}>
      <figcaption className="small">
        {shown ? (
          <>
            <strong>{dayName(shown.date)}</strong>: {money(shown.amount)}
            {shown.estimated ? <span className="muted"> (estimate, so far)</span> : null}
          </>
        ) : (
          <span className="muted">By day · highest {money(max)}</span>
        )}
      </figcaption>
      <div className="bars">
        {days.map((d, i) => (
          <button
            type="button"
            key={d.date}
            className={`bar${d.estimated ? " estimated" : ""}${hover === i ? " on" : ""}`}
            aria-label={`${dayName(d.date)}: ${money(d.amount)}${d.estimated ? ", estimate" : ""}`}
            onMouseEnter={() => setHover(i)}
            onFocus={() => setHover(i)}
            onClick={() => setHover(i)}
          >
            <span className="stack" style={{ height: `${Math.max(d.amount > 0 ? 2 : 0, (d.amount / max) * 100)}%` }} />
          </button>
        ))}
      </div>
      <div className="axis muted small" aria-hidden="true">
        <span>{dayName(days[0]!.date)}</span>
        <span>{dayName(days.at(-1)!.date)}</span>
      </div>
    </figure>
  );
}

/** Each month's total, newest first: this month so far with its forecast, then the previous ones (without costs left out). */
function ByMonth({ current, previous, money }: { current: Costs | undefined; previous: MonthsCosts | undefined; money: (n: number) => string }) {
  const months = (previous?.months ?? []).filter((x) => x.amount >= 0.005 && x.month !== current?.month).reverse();
  const forecast = current && monthForecast(current);
  if (months.length === 0 && !current) return null;
  const max = Math.max(...months.map((x) => x.amount), current?.total ?? 0, forecast ?? 0, 0.01);
  const name = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString([], { month: "long", year: "numeric", timeZone: "UTC" });
  const bar = (amount: number) => `${Math.max(1, (amount / max) * 100)}%`;
  return (
    <div className="previous-months">
      <h3 className="small">By month</h3>
      <table className="services" data-testid="costs-months">
        <caption className="sr-only">The instance's costs by month: this month so far and its forecast, then the previous months</caption>
        <thead className="sr-only">
          <tr>
            <th>Month</th>
            <th>Cost</th>
          </tr>
        </thead>
        <tbody>
          {current && (
            <tr data-testid="costs-current-month">
              <td>
                <span className="service-name">
                  {name(current.month)}
                  <span className="muted"> (so far)</span>
                </span>
                <span className="share" aria-hidden="true">
                  {/* The forecast as a pale bar, the month to date over it. */}
                  <span className="forecast" style={{ width: bar(forecast ?? current.total) }}>
                    <span style={{ width: `${(forecast ?? 0) > 0 ? (current.total / forecast!) * 100 : 100}%` }} />
                  </span>
                </span>
              </td>
              <td className="amount">
                {money(current.total)}
                {forecast !== undefined && (
                  <div className="muted small" data-testid="costs-forecast">
                    forecast {money(forecast)}
                  </div>
                )}
              </td>
            </tr>
          )}
          {months.map((x) => (
            <tr key={x.month}>
              <td>
                <span className="service-name">
                  {name(x.month)}
                  {x.estimated && <span className="muted"> (not final yet)</span>}
                </span>
                <span className="share" aria-hidden="true">
                  <span style={{ width: bar(x.amount) }} />
                </span>
              </td>
              <td className="amount">{money(x.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {forecast !== undefined && <p className="muted small">The forecast assumes the rest of the month costs what its whole days so far cost on average.</p>}
    </div>
  );
}
