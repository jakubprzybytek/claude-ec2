import { CostExplorerClient, GetCostAndUsageCommand } from "@aws-sdk/client-cost-explorer";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it } from "vitest";
import {
  CACHE_MS,
  cachedMonthCosts,
  cachedPreviousMonthsCosts,
  clearCostsCache,
  instancePart,
  MONTHS_CACHE_MS,
  monthCosts,
  NO_ACCESS,
  previousMonthsCosts,
} from "../../src/costs.ts";
import { HttpError } from "../../src/instance.ts";

const ce = mockClient(CostExplorerClient);
const NOW = new Date("2026-11-03T10:00:00Z");

const COMPUTE = "Amazon Elastic Compute Cloud - Compute";
const RUNNING = "EU-BoxUsage:t4g.medium";
const DISK = "EU-EBS:VolumeUsage.gp3";
const IPV4 = "EU-PublicIPv4:InUseAddress";

/** A day's (or month's) cost lines, keyed by their group keys joined with "|". */
const day = (date: string, lines: Record<string, number>, estimated = false) => ({
  TimePeriod: { Start: date, End: "" },
  Estimated: estimated,
  Groups: Object.entries(lines).map(([k, v]) => ({ Keys: k.split("|"), Metrics: { UnblendedCost: { Amount: String(v), Unit: "USD" } } })),
});

beforeEach(() => {
  ce.reset();
  clearCostsCache();
  ce.on(GetCostAndUsageCommand).resolves({
    ResultsByTime: [
      day("2026-11-01", { [RUNNING]: 0.8, [DISK]: 0.08, [IPV4]: 0.12 }),
      // Tagged lines of other usage types (data transfer) are the instance's too.
      day("2026-11-02", { "EU-CPUCredits:t4g": 0.001, [DISK]: 0.08, "EU-DataTransfer-Out-Bytes": 0.5 }),
      day("2026-11-03", { [RUNNING]: 0.2 }, true),
    ],
  });
});

describe("instance costs", () => {
  it("sums the instance's tagged costs by part and by day, in one request", async () => {
    const c = await monthCosts(NOW);
    expect(c).toMatchObject({ month: "2026-11", currency: "USD" });
    expect(c.total).toBeCloseTo(1.781);
    expect(c.parts).toEqual([
      { name: "Running time", amount: expect.closeTo(1.001) },
      { name: "Other", amount: expect.closeTo(0.5) },
      { name: "Disk", amount: expect.closeTo(0.16) },
      { name: "Public IPv4", amount: expect.closeTo(0.12) },
    ]);
    expect(c.days.map((d) => [d.date, d.estimated])).toEqual([
      ["2026-11-01", false],
      ["2026-11-02", false],
      ["2026-11-03", true],
    ]);
    expect(c.days.map((d) => d.amount)).toEqual([expect.closeTo(1), expect.closeTo(0.581), expect.closeTo(0.2)]);
    const calls = ce.commandCalls(GetCostAndUsageCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[0].input).toMatchObject({
      TimePeriod: { Start: "2026-11-01", End: "2026-11-04" },
      Granularity: "DAILY",
      Filter: {
        And: [{ Tags: { Key: "sst:app", Values: ["claude-ec2"] } }, { Dimensions: { Key: "SERVICE", Values: [COMPUTE, "EC2 - Other", "Amazon Virtual Private Cloud"] } }],
      },
      GroupBy: [{ Key: "USAGE_TYPE" }],
    });
  });

  it("tells the instance's parts apart by usage type", () => {
    expect(instancePart("BoxUsage:t4g.medium")).toBe("Running time");
    expect(instancePart("EU-CPUCredits:t4g")).toBe("Running time");
    expect(instancePart("EU-EBS:SnapshotUsage")).toBe("Disk");
    expect(instancePart("EU-PublicIPv4:InUseAddress")).toBe("Public IPv4");
    expect(instancePart("EU-DataTransfer-Regional-Bytes")).toBe("Other");
    expect(instancePart("EU-NatGateway-Hours")).toBe("Other");
  });

  it("follows the result pages, adding up a day split across them once", async () => {
    ce.on(GetCostAndUsageCommand)
      .resolvesOnce({ ResultsByTime: [day("2026-11-01", { [RUNNING]: 1 })], NextPageToken: "p2" })
      .resolves({ ResultsByTime: [day("2026-11-01", { [DISK]: 2 })] });
    const c = await monthCosts(NOW);
    expect(c.days).toEqual([{ date: "2026-11-01", amount: 3, estimated: false }]);
    expect(ce.commandCalls(GetCostAndUsageCommand)[1]!.args[0].input.NextPageToken).toBe("p2");
  });

  it("asks Cost Explorer again only after the cache time or in a new month", async () => {
    await cachedMonthCosts(NOW);
    await Promise.all([cachedMonthCosts(new Date(NOW.getTime() + 1000)), cachedMonthCosts(new Date(NOW.getTime() + CACHE_MS - 1))]);
    expect(ce.commandCalls(GetCostAndUsageCommand)).toHaveLength(1);
    await cachedMonthCosts(new Date(NOW.getTime() + CACHE_MS));
    expect(ce.commandCalls(GetCostAndUsageCommand)).toHaveLength(2);
    await cachedMonthCosts(new Date("2026-12-01T00:00:00Z"));
    expect(ce.commandCalls(GetCostAndUsageCommand)).toHaveLength(3);
  });

  it("says why when the role may not read Cost Explorer", async () => {
    ce.on(GetCostAndUsageCommand).rejects(Object.assign(new Error("not authorized to perform: ce:GetCostAndUsage"), { name: "AccessDeniedException" }));
    const e = await monthCosts(NOW).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HttpError);
    expect(e).toMatchObject({ status: 503, message: NO_ACCESS });
  });

  it("does not keep a failure", async () => {
    ce.on(GetCostAndUsageCommand)
      .rejectsOnce(new Error("throttled"))
      .resolves({ ResultsByTime: [day("2026-11-01", { [RUNNING]: 1 })] });
    await expect(cachedMonthCosts(NOW)).rejects.toThrow("throttled");
    await expect(cachedMonthCosts(NOW)).resolves.toMatchObject({ month: "2026-11" });
  });
});

describe("previous months", () => {
  const DEC = new Date("2026-12-01T09:00:00Z");
  const month = (start: string, lines: Record<string, number>, estimated = false) => day(start, lines, estimated);

  it("adds up each month in one request: by usage type before the tag, the tagged lines after", async () => {
    ce.on(GetCostAndUsageCommand).resolves({
      ResultsByTime: [
        month("2026-10-01", { [`sst:app$|${RUNNING}`]: 1.7, [`sst:app$|${DISK}`]: 0.35, "sst:app$|EU-DataTransfer-Out-Bytes": 0.4 }),
        month("2026-11-01", { [`sst:app$|${RUNNING}`]: 5, [`sst:app$claude-ec2|${RUNNING}`]: 1, [`sst:app$claude-ec2|EU-DataTransfer-Out-Bytes`]: 0.1, [`sst:app$albedo|${DISK}`]: 9 }, true),
      ],
    });
    const c = await previousMonthsCosts(DEC);
    expect(c.months).toEqual([
      { month: "2026-10", amount: expect.closeTo(2.05), estimated: false },
      { month: "2026-11", amount: expect.closeTo(6.1), estimated: true },
    ]);
    const calls = ce.commandCalls(GetCostAndUsageCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[0].input).toMatchObject({
      TimePeriod: { Start: "2026-10-01", End: "2026-12-01" },
      Granularity: "MONTHLY",
      GroupBy: [{ Type: "TAG", Key: "sst:app" }, { Key: "USAGE_TYPE" }],
    });
  });

  it("counts untagged lines from December 2026 on as not the instance's", async () => {
    ce.on(GetCostAndUsageCommand).resolves({
      ResultsByTime: [month("2026-12-01", { [`sst:app$|${RUNNING}`]: 5, [`sst:app$claude-ec2|${DISK}`]: 2 })],
    });
    const c = await previousMonthsCosts(new Date("2027-01-02T00:00:00Z"));
    expect(c.months.at(-1)).toEqual({ month: "2026-12", amount: 2, estimated: false });
  });

  it("asks only for the months Cost Explorer keeps (13 back)", async () => {
    ce.on(GetCostAndUsageCommand).resolves({ ResultsByTime: [] });
    await previousMonthsCosts(new Date("2028-03-15T00:00:00Z"));
    expect(ce.commandCalls(GetCostAndUsageCommand)[0]!.args[0].input.TimePeriod).toEqual({ Start: "2027-02-01", End: "2028-03-01" });
  });

  it("does not ask before there is a previous month", async () => {
    expect((await previousMonthsCosts(new Date("2026-10-20T00:00:00Z"))).months).toEqual([]);
    expect(ce.commandCalls(GetCostAndUsageCommand)).toHaveLength(0);
  });

  it("asks again only after a day or in a new month", async () => {
    ce.on(GetCostAndUsageCommand).resolves({ ResultsByTime: [] });
    await cachedPreviousMonthsCosts(DEC);
    await cachedPreviousMonthsCosts(new Date(DEC.getTime() + MONTHS_CACHE_MS - 1));
    expect(ce.commandCalls(GetCostAndUsageCommand)).toHaveLength(1);
    await cachedPreviousMonthsCosts(new Date(DEC.getTime() + MONTHS_CACHE_MS));
    expect(ce.commandCalls(GetCostAndUsageCommand)).toHaveLength(2);
    await cachedPreviousMonthsCosts(new Date("2027-01-01T00:00:00Z"));
    expect(ce.commandCalls(GetCostAndUsageCommand)).toHaveLength(3);
  });
});
