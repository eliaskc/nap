import { createFileRoute } from "@tanstack/react-router";
import { ArrowLeftIcon, ChevronRightIcon, LockIcon } from "lucide-react";
import * as React from "react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "~/components/ui/chart";
import { Skeleton } from "~/components/ui/skeleton";
import { Card } from "~/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import type { UsageCounts, UsageReport } from "~/lib/extension-usage";
import { cn } from "~/lib/utils";
import { NAP_NAME } from "~/nap.config";

/**
 * /usage: which naps make the deployment's extensions call the services behind them (Amplitude,
 * BigQuery, Meta …), how often, at what cost, and in which hours. Services limit by the hour, so
 * each extension shows its calls (or cost) over time, stacked by nap. Naps the viewer cannot open
 * show only who owns them.
 */
export const Route = createFileRoute("/usage")({
  head: () => ({ meta: [{ title: `Data usage · ${NAP_NAME}` }] }),
  component: UsagePage,
});

type Extension = UsageReport["extensions"][number];
type Total = UsageReport["totals"][number];

const RANGES = [
  { days: 1, label: "24 h" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
];
/** The naps a chart colours; the rest are "Other naps". */
const COLOURS = [
  "oklch(0.62 0.17 250)",
  "oklch(0.74 0.15 65)",
  "oklch(0.65 0.15 155)",
  "oklch(0.6 0.18 300)",
  "oklch(0.66 0.19 20)",
];
const OTHER = "oklch(0.78 0 0)";
/** The chart's value axis, in pixels. */
const Y_AXIS = 52;

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; report: UsageReport };

function UsagePage() {
  const [days, setDays] = React.useState(7);
  const [state, setState] = React.useState<State>({ kind: "loading" });

  React.useEffect(() => {
    let cancelled = false;
    fetch(`/api/usage?days=${days}`)
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as UsageReport & {
          error?: string;
        };
        if (!response.ok) throw new Error(body.error ?? "Something went wrong");
        if (!cancelled) setState({ kind: "ready", report: body });
      })
      .catch(
        (caught: unknown) =>
          !cancelled &&
          setState({
            kind: "error",
            message: caught instanceof Error ? caught.message : "Something went wrong",
          }),
      );
    return () => {
      cancelled = true;
    };
  }, [days]);

  const report = state.kind === "ready" ? state.report : null;

  return (
    <main className="min-h-dvh bg-background p-5 text-foreground">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
        <a
          href="/"
          className="inline-flex items-center gap-1.5 self-start text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon className="size-4" />
          Back to {NAP_NAME}
        </a>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-semibold tracking-tight">Data usage</h1>
            <p className="text-sm text-muted-foreground">
              Which naps make {NAP_NAME} call the services behind its data APIs, and when.
            </p>
          </div>
          <Tabs value={days} onValueChange={(value) => setDays(Number(value))}>
            <TabsList>
              {RANGES.map((range) => (
                <TabsTrigger key={range.days} value={range.days} className="px-3">
                  {range.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>

        {state.kind === "loading" && <Skeleton className="h-96" />}
        {state.kind === "error" && <p className="text-sm text-destructive">{state.message}</p>}
        {report && report.extensions.length === 0 && (
          <p className="text-sm text-muted-foreground">This {NAP_NAME} has no data APIs.</p>
        )}
        {report && report.extensions.length > 0 && <Usage report={report} />}
      </div>
    </main>
  );
}

/** What one extension did in the range. */
function summarize(extension: Extension, report: UsageReport) {
  const byCost = Boolean(extension.cost);
  const measure = (counts: UsageCounts) => (byCost ? counts.cost : counts.calls);
  const totals = report.totals
    .filter((total) => total.extension === extension.name)
    .sort((a, b) => measure(b) - measure(a) || b.requests - a.requests);
  const sum = totals.reduce(
    (all, total) => ({
      requests: all.requests + total.requests,
      calls: all.calls + total.calls,
      cost: all.cost + total.cost,
    }),
    { requests: 0, calls: 0, cost: 0 },
  );
  return {
    extension,
    byCost,
    measure,
    totals,
    sum,
    used: totals.length > 0,
    busiest: report.busiest.find((hour) => hour.extension === extension.name),
    coloured: totals.filter((total) => measure(total) > 0).slice(0, COLOURS.length),
  };
}
type Summary = ReturnType<typeof summarize>;

/** The start of every hour or day in the range, as the series names them. */
function bucketStarts(report: UsageReport) {
  const step = report.bucket === "day" ? 24 * 3_600_000 : 3_600_000;
  const first = new Date(report.since).getTime();
  const start = report.bucket === "day" ? Math.floor(first / step) * step : first;
  const starts: Array<string> = [];
  for (let time = start; time <= Date.now(); time += step) {
    starts.push(new Date(time).toISOString().replace(".000Z", "Z"));
  }
  return starts;
}

/** A strip with one card per extension, and the chosen one in detail below. */
function Usage({ report }: { report: UsageReport }) {
  const summaries = report.extensions.map((extension) => summarize(extension, report));
  const [chosen, setChosen] = React.useState<string | null>(null);
  // The chosen extension, else the first that was used in the range.
  const shown =
    summaries.find((summary) => summary.extension.name === chosen) ??
    summaries.find((summary) => summary.used) ??
    summaries[0];
  return (
    <>
      <div className="flex flex-wrap gap-3">
        {summaries.map((summary) => (
          <SummaryCard
            key={summary.extension.name}
            summary={summary}
            report={report}
            selected={summary === shown}
            onSelect={() => setChosen(summary.extension.name)}
          />
        ))}
      </div>
      <Detail key={shown.extension.name} summary={shown} report={report} />
    </>
  );
}

function SummaryCard({
  summary,
  report,
  selected,
  onSelect,
}: {
  summary: Summary;
  report: UsageReport;
  selected: boolean;
  onSelect: () => void;
}) {
  const { extension, byCost, sum, used, busiest } = summary;
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "flex min-w-52 flex-1 basis-0 flex-col gap-2.5 rounded-xl bg-card px-4 py-3.5 text-left ring-1 ring-foreground/10 transition-shadow",
        selected ? "ring-2 ring-foreground" : "hover:ring-foreground/25",
        !used && !selected && "opacity-60",
      )}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="font-mono text-[13px] font-semibold">nap.{extension.name}</span>
        {used ? (
          <Pill tone="green">{Math.round(sharedShare(sum) * 100)}% cached</Pill>
        ) : (
          <Pill>Idle</Pill>
        )}
      </span>
      <span className="flex items-baseline gap-2">
        <span className="text-[22px] leading-7 font-semibold tracking-tight tabular-nums">
          {!used ? "–" : byCost ? formatShort(sum.cost, extension) : formatNumber(sum.calls)}
        </span>
        <span className="text-xs text-muted-foreground">
          {!used ? "no calls" : byCost ? extension.cost : "calls"}
        </span>
      </span>
      <Sparkline summary={summary} report={report} selected={selected} />
      <span className="flex justify-between gap-2 text-[11.5px] text-muted-foreground tabular-nums">
        <span>{used ? `${formatNumber(sum.calls)} calls` : "Not used in range"}</span>
        {busiest && <span>Peak {formatHour(busiest.hour)}</span>}
      </span>
    </button>
  );
}

/** The extension's calls (or cost) over the range, in at most 28 bars, the highest marked. */
function Sparkline({
  summary,
  report,
  selected,
}: {
  summary: Summary;
  report: UsageReport;
  selected: boolean;
}) {
  const BARS = 28;
  const starts = bucketStarts(report);
  const index = new Map(starts.map((at, position) => [at, position]));
  const per = Math.max(1, Math.ceil(starts.length / BARS));
  const bars = Array.from({ length: Math.ceil(starts.length / per) }, () => 0);
  for (const point of report.series) {
    const position = index.get(point.at);
    if (point.extension !== summary.extension.name || position === undefined) continue;
    bars[Math.floor(position / per)] += summary.measure(point);
  }
  const max = Math.max(...bars, 0);
  return (
    <span className="flex h-7 items-end gap-0.5">
      {bars.map((value, position) => (
        <span
          key={position}
          className={cn(
            "flex-1 rounded-[1.5px]",
            max === 0
              ? "bg-border"
              : value === max
                ? selected
                  ? "bg-[oklch(0.6_0.17_252)]"
                  : "bg-muted-foreground"
                : selected
                  ? "bg-[oklch(0.6_0.17_252/0.38)]"
                  : "bg-foreground/15",
          )}
          style={{ height: max ? Math.max(2, Math.round((value / max) * 26)) : 2 }}
        />
      ))}
    </span>
  );
}

function Pill({ tone, children }: { tone?: "green" | "amber"; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] leading-[1.4] font-medium whitespace-nowrap tabular-nums",
        tone === "green"
          ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400"
          : tone === "amber"
            ? "bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400"
            : "bg-muted text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

function Detail({ summary, report }: { summary: Summary; report: UsageReport }) {
  const { extension, byCost, sum, used, busiest, totals, coloured } = summary;
  return (
    <Card className="gap-0 py-0">
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 border-b px-5 py-4 lg:flex-nowrap">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="font-mono text-[15px] font-semibold">nap.{extension.name}</span>
          <span className="truncate text-xs text-muted-foreground">· {extension.summary}</span>
        </div>
        {used && (
          <dl className="flex shrink-0 flex-wrap gap-x-7 gap-y-2">
            <Stat label="Upstream calls" value={formatNumber(sum.calls)} />
            <Stat label="Page requests" value={formatNumber(sum.requests)} />
            <Stat
              label="Shared cache"
              value={sum.requests ? `${Math.round(sharedShare(sum) * 100)}%` : "–"}
              accent
            />
            {byCost && (
              <Stat label={capitalize(extension.cost!)} value={formatShort(sum.cost, extension)} />
            )}
            {busiest && (
              <Stat
                label={`Busiest · ${formatHour(busiest.hour)}`}
                value={
                  byCost
                    ? formatShort(busiest.cost, extension)
                    : `${formatNumber(busiest.calls)} calls`
                }
              />
            )}
          </dl>
        )}
      </div>
      {used ? (
        <>
          <div className="px-5 pt-5 pb-4">
            <UsageChart extension={extension} report={report} coloured={coloured} />
          </div>
          <div className="border-t px-5 pt-1 pb-4">
            <NapTable extension={extension} report={report} totals={totals} coloured={coloured} />
          </div>
        </>
      ) : (
        <p className="px-5 py-10 text-center text-sm text-muted-foreground">
          No nap used nap.{extension.name} in this range.
        </p>
      )}
    </Card>
  );
}

function Stat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="flex flex-col-reverse gap-px">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "text-base font-semibold tabular-nums",
          accent && "text-emerald-700 dark:text-emerald-400",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

/** Calls (or cost) per hour or day, stacked by nap. */
function UsageChart({
  extension,
  report,
  coloured,
}: {
  extension: Extension;
  report: UsageReport;
  coloured: Array<Total>;
}) {
  const byCost = Boolean(extension.cost);
  const keys = new Map(coloured.map((total, index) => [total.nap, `n${index}`]));
  const config: ChartConfig = Object.fromEntries([
    ...coloured.map((total, index) => [
      `n${index}`,
      { label: napLabel(total.nap, report), color: COLOURS[index] },
    ]),
    ["other", { label: "Other naps", color: OTHER }],
  ]);
  const data = (() => {
    const rows: Array<Record<string, number | string>> = bucketStarts(report).map((at) => ({ at }));
    const index = new Map(rows.map((row, position) => [row.at as string, position]));
    for (const point of report.series) {
      if (point.extension !== extension.name) continue;
      const row = rows[index.get(point.at) ?? -1];
      if (!row) continue;
      const key = keys.get(point.nap) ?? "other";
      row[key] = ((row[key] as number | undefined) ?? 0) + (byCost ? point.cost : point.calls);
    }
    return rows;
  })();
  // The highest bar, named above the plot.
  const heights = data.map((row) =>
    Object.entries(row).reduce(
      (sum, [key, value]) => (key === "at" ? sum : sum + Number(value)),
      0,
    ),
  );
  const peak = heights.reduce(
    (best, value, position) => (value > heights[best] ? position : best),
    0,
  );
  const format = (value: number) => (byCost ? formatCost(value, extension) : formatNumber(value));
  const formatAt = (at: string) => (report.bucket === "day" ? formatDay(at) : formatHour(at));
  const hasOther = data.some((row) => row.other);

  return (
    <div className="relative pt-5">
      {heights[peak] > 0 && (
        <div
          className="pointer-events-none absolute top-0 z-10 rounded-md border bg-card px-2 py-0.5 text-[11px] whitespace-nowrap text-muted-foreground shadow-xs"
          style={{
            left: `calc(${Y_AXIS}px + (100% - ${Y_AXIS}px) * ${Math.min(0.72, peak / data.length)})`,
          }}
        >
          Peak{" "}
          <span className="font-semibold text-foreground tabular-nums">
            {byCost ? formatShort(heights[peak], extension) : formatNumber(heights[peak])}
          </span>{" "}
          · {formatAt(String(data[peak].at))}
        </div>
      )}
      <ChartContainer config={config} className="aspect-auto h-64 w-full">
        <BarChart data={data} margin={{ left: 0, right: 0, top: 4 }} barCategoryGap={1}>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="at"
            tickLine={false}
            axisLine={false}
            minTickGap={48}
            tickFormatter={(at: string) =>
              report.bucket === "day" || report.days > 1 ? formatDay(at) : formatClock(at)
            }
          />
          <YAxis
            tickLine={false}
            axisLine={false}
            width={Y_AXIS}
            tickFormatter={(value: number) => (byCost ? formatShort(value, extension) : `${value}`)}
          />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", opacity: 0.6 }}
            content={
              <ChartTooltipContent
                labelFormatter={(_, payload) => formatAt(String(payload?.[0]?.payload?.at ?? ""))}
                formatter={(value, name, item) => (
                  <div className="flex w-full min-w-44 items-center gap-2">
                    <span
                      className="size-2.5 shrink-0 rounded-[2px]"
                      style={{ background: item.color }}
                    />
                    <span className="text-muted-foreground">{config[String(name)]?.label}</span>
                    <span className="ml-auto font-mono font-medium tabular-nums">
                      {format(Number(value))}
                    </span>
                  </div>
                )}
              />
            }
          />
          <ChartLegend content={<ChartLegendContent />} />
          {coloured.map((_, index) => (
            <Bar
              key={index}
              dataKey={`n${index}`}
              stackId="naps"
              fill={`var(--color-n${index})`}
              isAnimationActive={false}
            />
          ))}
          {hasOther && (
            <Bar
              dataKey="other"
              stackId="naps"
              fill="var(--color-other)"
              isAnimationActive={false}
            />
          )}
        </BarChart>
      </ChartContainer>
    </div>
  );
}

function NapTable({
  extension,
  report,
  totals,
  coloured,
}: {
  extension: Extension;
  report: UsageReport;
  totals: Array<Total>;
  coloured: Array<Total>;
}) {
  const byCost = Boolean(extension.cost);
  const [open, setOpen] = React.useState<string | null>(null);
  const colour = (nap: string) => {
    const index = coloured.findIndex((total) => total.nap === nap);
    return index < 0 ? OTHER : COLOURS[index];
  };
  const columns = byCost ? 6 : 5;
  const measure = (total: Total) => (byCost ? total.cost : total.calls);
  const whole = totals.reduce((sum, total) => sum + measure(total), 0) || 1;
  return (
    <table className="w-full text-sm">
      <thead className="text-xs text-muted-foreground">
        <tr className="border-b text-left">
          <th className="py-2 pr-3 font-normal">Nap</th>
          <th className="w-40 px-3 py-2 font-normal">Share</th>
          <th className="px-3 py-2 text-right font-normal">Requests</th>
          <th className="px-3 py-2 text-right font-normal">Calls</th>
          {byCost && (
            <th className="px-3 py-2 text-right font-normal">{capitalize(extension.cost!)}</th>
          )}
          <th className="py-2 pl-3 text-right font-normal">Busiest hour</th>
        </tr>
      </thead>
      <tbody>
        {totals.map((total) => {
          const expanded = open === total.nap;
          const peakHour = byCost ? total.peakCostHour : total.peakHour;
          const peak = byCost
            ? formatCost(total.peakCost, extension)
            : `${formatNumber(total.peakCalls)} calls`;
          return (
            <React.Fragment key={total.nap}>
              <tr
                className={cn("cursor-pointer hover:bg-muted/40", !expanded && "border-b")}
                onClick={() => setOpen(expanded ? null : total.nap)}
              >
                <td className="py-2 pr-3">
                  <span className="flex items-center gap-2">
                    <ChevronRightIcon
                      className={cn(
                        "size-3.5 shrink-0 text-muted-foreground transition-transform",
                        expanded && "rotate-90",
                      )}
                    />
                    <span
                      className="size-2.5 shrink-0 rounded-[2px]"
                      style={{ background: colour(total.nap) }}
                    />
                    <NapName nap={total.nap} report={report} />
                  </span>
                </td>
                <td className="px-3 py-2">
                  <span className="flex items-center gap-2">
                    <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                      <span
                        className="block h-full rounded-full"
                        style={{
                          width: `${Math.max(3, (measure(total) / whole) * 100)}%`,
                          background: colour(total.nap),
                        }}
                      />
                    </span>
                    <span className="w-8 text-right text-[11.5px] text-muted-foreground tabular-nums">
                      {Math.round((measure(total) / whole) * 100)}%
                    </span>
                  </span>
                </td>
                <td className="px-3 py-2 text-right text-muted-foreground tabular-nums">
                  {formatNumber(total.requests)}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{formatNumber(total.calls)}</td>
                {byCost && (
                  <td className="px-3 py-2 text-right tabular-nums">
                    {formatCost(total.cost, extension)}
                  </td>
                )}
                <td className="py-2 pl-3 text-right text-muted-foreground tabular-nums">
                  {peakHour ? (
                    <>
                      <span className="text-foreground">{peak}</span> · {formatHour(peakHour)}
                    </>
                  ) : (
                    "–"
                  )}
                </td>
              </tr>
              {expanded && (
                <tr className="border-b">
                  <td colSpan={columns} className="pt-0.5 pr-3 pb-3.5 pl-9">
                    <Breakdown extension={extension} report={report} nap={total.nap} />
                  </td>
                </tr>
              )}
            </React.Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

/** What one nap asked for (endpoint, account …), and how it was answered. */
function Breakdown({
  extension,
  report,
  nap,
}: {
  extension: Extension;
  report: UsageReport;
  nap: string;
}) {
  const byCost = Boolean(extension.cost);
  const rows = report.labels.filter((row) => row.extension === extension.name && row.nap === nap);
  const labels = [...new Set(rows.map((row) => row.label))];
  return (
    <ul className="flex flex-col gap-1.5 text-xs">
      {labels.map((label) => {
        const mine = rows.filter((row) => row.label === label);
        const calls = mine.reduce((sum, row) => sum + row.calls, 0);
        const cost = mine.reduce((sum, row) => sum + row.cost, 0);
        // Background refreshes are no page's request: they show what they called.
        const outcomes = mine
          .map((row) => ({ outcome: row.outcome, count: row.requests || row.calls }))
          .filter((row) => row.count > 0)
          .sort((a, b) => b.count - a.count);
        return (
          <li
            key={label}
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border px-2.5 py-1.5"
          >
            <span className="truncate font-mono text-[11.5px]">{label || "–"}</span>
            <span className="flex flex-wrap items-center gap-1.5">
              {outcomes.map((row) => (
                <Pill
                  key={row.outcome}
                  tone={
                    row.outcome === "cached"
                      ? "green"
                      : row.outcome.startsWith("stale")
                        ? "amber"
                        : undefined
                  }
                >
                  {formatNumber(row.count)} {row.outcome}
                </Pill>
              ))}
              <span className="ml-2 font-medium tabular-nums">
                {formatNumber(calls)} calls
                {byCost && ` · ${formatCost(cost, extension)}`}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function NapName({ nap, report }: { nap: string; report: UsageReport }) {
  const info = report.naps[nap];
  if (!info || info.state !== "open") {
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        {info?.state === "private" && <LockIcon className="size-3" />}
        {napLabel(nap, report)}
      </span>
    );
  }
  return (
    <span className="flex min-w-0 items-baseline gap-1.5">
      <a
        href={`/${info.slug}`}
        className="truncate hover:underline"
        onClick={(event) => event.stopPropagation()}
      >
        {info.title || info.slug}
      </a>
      {info.owner && <span className="shrink-0 text-xs text-muted-foreground">{info.owner}</span>}
    </span>
  );
}

function napLabel(nap: string, report: UsageReport) {
  const info = report.naps[nap];
  if (!info || info.state === "deleted") return "Deleted nap";
  if (info.state === "private") return info.owner ? `${info.owner}'s private nap` : "Private nap";
  return info.title || info.slug;
}

/** Of the page's requests, how many did not need a call. */
function sharedShare(counts: UsageCounts) {
  return counts.requests ? Math.max(0, 1 - counts.calls / counts.requests) : 0;
}

function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function formatNumber(value: number) {
  return Math.round(value).toLocaleString("en-US");
}

function formatCost(value: number, extension: Extension) {
  if (extension.format !== "bytes") return formatNumber(value);
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return `${size >= 10 || unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}

/** For the axis: 12k, 1.5M, 3 GB. */
function formatShort(value: number, extension: Extension) {
  if (extension.format === "bytes") return formatCost(value, extension);
  return new Intl.NumberFormat("en-US", { notation: "compact" }).format(value);
}

/** "Mon 21 Dec, 14:00" in the viewer's time. */
function formatHour(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatClock(iso: string) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function formatDay(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
