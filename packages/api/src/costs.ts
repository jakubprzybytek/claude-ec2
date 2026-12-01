// The Claude Code instance's costs from Cost Explorer: the current month to date by part (running time, disk, public
// IPv4) and by day, and the previous months' totals. Cost Explorer charges $0.01 a request and refreshes its data a few
// times a day: one request per answer, kept in the function's memory while it stays warm, and in the browser
// (costsCache.ts): the current month for CACHE_MS, the previous months (which hardly change) for MONTHS_CACHE_MS.

import { CostExplorerClient, GetCostAndUsageCommand } from "@aws-sdk/client-cost-explorer";
import { HttpError } from "./instance.ts";

/** Cost Explorer has a single endpoint, in us-east-1. */
export const ce = new CostExplorerClient({ region: "us-east-1" });

export const CACHE_MS = 6 * 3600_000;
export const MONTHS_CACHE_MS = 24 * 3600_000;

export const NO_ACCESS = "Costs are not available yet: the app may not read Cost Explorer (the boundary claude-ec2-Boundary needs the Costs statement, infra/github/README.md).";

export type InstancePart = "Running time" | "Disk" | "Public IPv4" | "Other";

export interface Costs {
  /** "2026-11" */
  month: string;
  currency: string;
  /** The instance's costs month to date, today's partial costs included. */
  total: number;
  /** By part, largest first; parts under a cent left out. */
  parts: { name: InstancePart; amount: number }[];
  /** Every day from the 1st to today. */
  days: { date: string; amount: number; estimated: boolean }[];
  /** When Cost Explorer was asked (epoch ms). */
  updatedAt: number;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

// The instance, its volume and its address carry the cost tag sst:app=claude-ec2 (since 25 Nov 2026): its costs are the
// tagged lines of the EC2 and VPC services (the app's serverless parts carry the tag too, under other services). Before
// the tag, Claude Code was the account's only EC2 instance, so its costs there are told apart by usage type: running
// time and CPU credits (EC2 - Compute), EBS volume and snapshots (EC2 - Other), public IPv4 address (VPC).
const INSTANCE_SERVICES = ["Amazon Elastic Compute Cloud - Compute", "EC2 - Other", "Amazon Virtual Private Cloud"];
export const TAG = { Key: "sst:app", Values: ["claude-ec2"] };
/** The first month the tag covers whole; earlier months are counted by usage type. */
export const TAGGED_FROM = "2026-12";
/** The Claude Code instance was launched in October 2026 (an older volume in 2025 was not its). */
export const FIRST_MONTH = "2026-10";
const INSTANCE_USAGE: [RegExp, Exclude<InstancePart, "Other">][] = [
  [/(^|-)(BoxUsage|CPUCredits)(:|$)/, "Running time"],
  [/(^|-)EBS:/, "Disk"],
  [/(^|-)PublicIPv4:/, "Public IPv4"],
];

/** The instance part of a cost line of the instance's services, from its usage type (e.g. "EU-EBS:VolumeUsage.gp3"). */
export function instancePart(usageType: string): InstancePart {
  return INSTANCE_USAGE.find(([re]) => re.test(usageType))?.[1] ?? "Other";
}

const send = <Q extends ConstructorParameters<typeof GetCostAndUsageCommand>[0]>(q: Q) =>
  ce.send(new GetCostAndUsageCommand(q)).catch((e: unknown) => {
    // Without the boundary's Costs statement the role may not read Cost Explorer: the card says why it is empty.
    if ((e as Error).name === "AccessDeniedException") {
      console.warn("GetCostAndUsage", (e as Error).message);
      throw new HttpError(503, NO_ACCESS);
    }
    throw e;
  });

export async function monthCosts(now = new Date()): Promise<Costs> {
  const today = day(now);
  const first = `${today.slice(0, 7)}-01`;
  const tomorrow = day(new Date(now.getTime() + 86_400_000));
  const query = {
    TimePeriod: { Start: first, End: tomorrow },
    Granularity: "DAILY" as const,
    Metrics: ["UnblendedCost"],
    Filter: { And: [{ Tags: TAG }, { Dimensions: { Key: "SERVICE" as const, Values: INSTANCE_SERVICES } }] },
    GroupBy: [{ Type: "DIMENSION" as const, Key: "USAGE_TYPE" }],
  };

  const byPart = new Map<InstancePart, number>();
  const days: Costs["days"] = [];
  let currency = "USD";
  let res = await send(query);
  for (;;) {
    for (const r of res.ResultsByTime ?? []) {
      const date = r.TimePeriod?.Start ?? "";
      // A day can come back in two pages: add to it rather than adding it twice.
      let d = days.at(-1);
      if (d?.date !== date) {
        d = { date, amount: 0, estimated: r.Estimated ?? false };
        days.push(d);
      }
      for (const g of r.Groups ?? []) {
        const part = instancePart(g.Keys?.[0] ?? "");
        const m = g.Metrics?.["UnblendedCost"];
        const a = Number(m?.Amount ?? 0);
        if (m?.Unit) currency = m.Unit;
        d.amount += a;
        byPart.set(part, (byPart.get(part) ?? 0) + a);
      }
    }
    if (!res.NextPageToken) break;
    res = await send({ ...query, NextPageToken: res.NextPageToken });
  }

  return {
    month: today.slice(0, 7),
    currency,
    total: days.reduce((s, d) => s + d.amount, 0),
    parts: [...byPart]
      .map(([name, amount]) => ({ name, amount }))
      .filter((p) => p.amount >= 0.005)
      .sort((a, b) => b.amount - a.amount),
    days,
    updatedAt: now.getTime(),
  };
}

export interface MonthsCosts {
  currency: string;
  /** The instance's total of each month from FIRST_MONTH to the previous one (at most 13 back), oldest first. */
  months: { month: string; amount: number; estimated: boolean }[];
  updatedAt: number;
}

const monthOf = (d: Date) => d.toISOString().slice(0, 7);

/** The previous months' totals: one request, by month, grouped by the tag and usage type. */
export async function previousMonthsCosts(now = new Date()): Promise<MonthsCosts> {
  const current = monthOf(now);
  // Cost Explorer keeps 13 months before the current one (14 in all).
  const earliest = monthOf(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 13, 1)));
  const from = earliest > FIRST_MONTH ? earliest : FIRST_MONTH;
  const answer: MonthsCosts = { currency: "USD", months: [], updatedAt: now.getTime() };
  if (from >= current) return answer;
  const query = {
    TimePeriod: { Start: `${from}-01`, End: `${current}-01` },
    Granularity: "MONTHLY" as const,
    Metrics: ["UnblendedCost"],
    Filter: { Dimensions: { Key: "SERVICE" as const, Values: INSTANCE_SERVICES } },
    GroupBy: [
      { Type: "TAG" as const, Key: TAG.Key },
      { Type: "DIMENSION" as const, Key: "USAGE_TYPE" },
    ],
  };
  let res = await send(query);
  for (;;) {
    for (const r of res.ResultsByTime ?? []) {
      const month = (r.TimePeriod?.Start ?? "").slice(0, 7);
      let m = answer.months.at(-1);
      if (m?.month !== month) {
        m = { month, amount: 0, estimated: r.Estimated ?? false };
        answer.months.push(m);
      }
      for (const g of r.Groups ?? []) {
        // Keys: "sst:app$claude-ec2" (or "sst:app$" untagged) and the usage type.
        const tag = (g.Keys?.[0] ?? "").split("$")[1] ?? "";
        const usage = g.Keys?.[1] ?? "";
        const counted = TAG.Values.includes(tag) || (tag === "" && month < TAGGED_FROM && instancePart(usage) !== "Other");
        if (!counted) continue;
        const c = g.Metrics?.["UnblendedCost"];
        if (c?.Unit) answer.currency = c.Unit;
        m.amount += Number(c?.Amount ?? 0);
      }
    }
    if (!res.NextPageToken) break;
    res = await send({ ...query, NextPageToken: res.NextPageToken });
  }
  return answer;
}

let cachedMonths: { month: string; at: number; costs: Promise<MonthsCosts> } | undefined;

/** previousMonthsCosts(), from memory for MONTHS_CACHE_MS (and within the same month). */
export function cachedPreviousMonthsCosts(now = new Date()): Promise<MonthsCosts> {
  const month = monthOf(now);
  if (cachedMonths && cachedMonths.month === month && now.getTime() - cachedMonths.at < MONTHS_CACHE_MS) return cachedMonths.costs;
  const costs = previousMonthsCosts(now);
  cachedMonths = { month, at: now.getTime(), costs };
  costs.catch(() => {
    if (cachedMonths?.costs === costs) cachedMonths = undefined;
  });
  return costs;
}

let cached: { month: string; at: number; costs: Promise<Costs> } | undefined;

/** monthCosts(), from memory for CACHE_MS (and within the same month); concurrent callers share one request. */
export function cachedMonthCosts(now = new Date()): Promise<Costs> {
  const month = now.toISOString().slice(0, 7);
  if (cached && cached.month === month && now.getTime() - cached.at < CACHE_MS) return cached.costs;
  const costs = monthCosts(now);
  cached = { month, at: now.getTime(), costs };
  // A failure is not kept: the next call asks again.
  costs.catch(() => {
    if (cached?.costs === costs) cached = undefined;
  });
  return costs;
}

/** For the tests. */
export function clearCostsCache() {
  cached = undefined;
  cachedMonths = undefined;
}
