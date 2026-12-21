import { Effect } from "effect";
import type { NapExtensionContext } from "../../nap.extension.ts";
import type { ExtensionEntry } from "~/lib/extensions";
import { listPeople, nameFromEmail } from "~/lib/profiles";
import { isSameEmail } from "~/lib/site-access";
import { Database } from "~/server/database";

/*
 * What extensions do for each nap (context.usage in nap.extension.ts), counted per hour in
 * extension_usage, and the report the usage page (/usage) shows: which naps make the extensions
 * call Amplitude, BigQuery, Meta …, how often, at what cost, and in which hours. Services limit
 * by the hour, so the busiest hours, and who was in them, are what the page leads with.
 */

/** How long counts are kept. */
export const KEEP_DAYS = 90;
/** The ranges the page offers, in days. */
export const RANGES = [1, 7, 30] as const;
/** How many of the busiest hours the report gives per extension. */
const BUSIEST = 8;

type UsageEntry = Parameters<NapExtensionContext["usage"]>[0];

/** The hour a time falls in, as stored: YYYY-MM-DDTHH:00:00Z. */
export function hourOf(time: number) {
  return `${new Date(time).toISOString().slice(0, 13)}:00:00Z`;
}

/** Adds one entry to its hour's counts. Bad values count as nothing rather than failing. */
export const recordUsage = Effect.fnUntraced(function* (
  db: Database["Service"],
  extension: string,
  slug: string,
  entry: UsageEntry,
) {
  const count = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
  const text = (value: unknown, max: number) =>
    typeof value === "string" ? value.trim().slice(0, max) : "";
  yield* db.run(
    `INSERT INTO extension_usage (hour, extension, site_slug, label, outcome, requests, calls, cost)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (hour, extension, site_slug, label, outcome) DO UPDATE SET
       requests = requests + excluded.requests,
       calls = calls + excluded.calls,
       cost = cost + excluded.cost`,
    hourOf(Date.now()),
    extension,
    slug,
    text(entry?.label, 100),
    text(entry?.outcome, 40) || "other",
    entry?.background ? 0 : 1,
    Math.round(count(entry?.calls)),
    count(entry?.cost),
  );
});

export type UsageNap = {
  slug: string;
  /** The title, for naps the viewer can open. */
  title: string | null;
  owner: string | null;
  /** "open": the viewer can open it. "private": they cannot, so it shows only who owns it. */
  state: "open" | "private" | "deleted";
};

/** Counts for one extension and nap, over the range or in one bucket of it. */
export type UsageCounts = { requests: number; calls: number; cost: number };

export type UsageReport = {
  days: number;
  /** The first hour in the range, and the bucket the series is in. */
  since: string;
  bucket: "hour" | "day";
  extensions: Array<{
    name: string;
    summary: string;
    cost: string | null;
    format: "number" | "bytes";
  }>;
  /** Naps by key: the slug, or for naps the viewer cannot open, a stand-in. */
  naps: Record<string, UsageNap>;
  /** Per extension and nap: the range's counts, and its busiest hour by calls and by cost. */
  totals: Array<
    UsageCounts & {
      extension: string;
      nap: string;
      peakHour: string | null;
      peakCalls: number;
      peakCostHour: string | null;
      peakCost: number;
      lastCallAt: string | null;
    }
  >;
  /** Calls and cost per bucket, extension, and nap. */
  series: Array<UsageCounts & { at: string; extension: string; nap: string }>;
  /** Each extension's busiest hours (by cost when it has one, else calls), with who was in them. */
  busiest: Array<
    UsageCounts & { extension: string; hour: string; naps: Array<UsageCounts & { nap: string }> }
  >;
  /** Per extension, nap, label, and outcome, over the range. */
  labels: Array<UsageCounts & { extension: string; nap: string; label: string; outcome: string }>;
};

/** The usage report for the last `days`, as the viewer may see it. */
export const usageReport = Effect.fn("usageReport")(function* (
  extensions: ReadonlyArray<ExtensionEntry>,
  email: string,
  days: number,
) {
  const db = yield* Database;
  const now = Date.now();
  const since = hourOf(now - (days * 24 - 1) * 3_600_000);
  // No scheduled jobs: old counts go whenever someone looks.
  yield* Effect.ignore(
    db.run("DELETE FROM extension_usage WHERE hour < ?", hourOf(now - KEEP_DAYS * 24 * 3_600_000)),
  );

  const hourly = yield* db.all<UsageCounts & { hour: string; extension: string; slug: string }>(
    `SELECT hour, extension, site_slug AS slug, SUM(requests) AS requests, SUM(calls) AS calls,
            SUM(cost) AS cost
     FROM extension_usage WHERE hour >= ?
     GROUP BY hour, extension, site_slug`,
    since,
  );
  const labelRows = yield* db.all<
    UsageCounts & { extension: string; slug: string; label: string; outcome: string }
  >(
    `SELECT extension, site_slug AS slug, label, outcome, SUM(requests) AS requests,
            SUM(calls) AS calls, SUM(cost) AS cost
     FROM extension_usage WHERE hour >= ?
     GROUP BY extension, site_slug, label, outcome
     ORDER BY calls DESC, requests DESC`,
    since,
  );

  const naps = yield* describeNaps([...new Set(hourly.map((row) => row.slug))], email);
  const key = (slug: string) => naps.keys.get(slug) ?? slug;
  const bucket = days > 7 ? "day" : "hour";
  const bucketOf = (hour: string) => (bucket === "day" ? `${hour.slice(0, 10)}T00:00:00Z` : hour);

  const totals = new Map<string, UsageReport["totals"][number]>();
  const series = new Map<string, UsageReport["series"][number]>();
  const hours = new Map<string, UsageReport["busiest"][number]>();
  const add = (into: UsageCounts, row: UsageCounts) => {
    into.requests += row.requests;
    into.calls += row.calls;
    into.cost += row.cost;
  };
  for (const row of hourly) {
    const nap = key(row.slug);
    const total = totals.get(`${row.extension}\n${nap}`) ?? {
      extension: row.extension,
      nap,
      requests: 0,
      calls: 0,
      cost: 0,
      peakHour: null,
      peakCalls: 0,
      peakCostHour: null,
      peakCost: 0,
      lastCallAt: null,
    };
    add(total, row);
    if (row.calls > total.peakCalls) {
      total.peakCalls = row.calls;
      total.peakHour = row.hour;
    }
    if (row.cost > total.peakCost) {
      total.peakCost = row.cost;
      total.peakCostHour = row.hour;
    }
    if (row.calls > 0 && (!total.lastCallAt || row.hour > total.lastCallAt)) {
      total.lastCallAt = row.hour;
    }
    totals.set(`${row.extension}\n${nap}`, total);

    const at = bucketOf(row.hour);
    const point = series.get(`${at}\n${row.extension}\n${nap}`) ?? {
      at,
      extension: row.extension,
      nap,
      requests: 0,
      calls: 0,
      cost: 0,
    };
    add(point, row);
    series.set(`${at}\n${row.extension}\n${nap}`, point);

    const hour = hours.get(`${row.hour}\n${row.extension}`) ?? {
      extension: row.extension,
      hour: row.hour,
      requests: 0,
      calls: 0,
      cost: 0,
      naps: [],
    };
    add(hour, row);
    const share = hour.naps.find((entry) => entry.nap === nap);
    if (share) add(share, row);
    else hour.naps.push({ nap, requests: row.requests, calls: row.calls, cost: row.cost });
    hours.set(`${row.hour}\n${row.extension}`, hour);
  }

  const described = extensions.map((extension) => ({
    name: extension.name,
    summary: extension.server.summary,
    cost: extension.server.usage?.cost ?? null,
    format: extension.server.usage?.format ?? ("number" as const),
  }));
  const hasCost = new Set(described.filter((entry) => entry.cost).map((entry) => entry.name));
  const weight = (entry: UsageReport["busiest"][number]) =>
    hasCost.has(entry.extension) ? entry.cost : entry.calls;
  const busiest = [...new Set(hourly.map((row) => row.extension))].flatMap((extension) =>
    [...hours.values()]
      .filter((entry) => entry.extension === extension && weight(entry) > 0)
      .sort((a, b) => weight(b) - weight(a) || (a.hour < b.hour ? 1 : -1))
      .slice(0, BUSIEST)
      .map((entry) => ({
        ...entry,
        naps: entry.naps.sort((a, b) =>
          hasCost.has(extension) ? b.cost - a.cost : b.calls - a.calls,
        ),
      })),
  );

  const labels = new Map<string, UsageReport["labels"][number]>();
  for (const row of labelRows) {
    const nap = key(row.slug);
    const id = `${row.extension}\n${nap}\n${row.label}\n${row.outcome}`;
    const entry = labels.get(id) ?? {
      extension: row.extension,
      nap,
      label: row.label,
      outcome: row.outcome,
      requests: 0,
      calls: 0,
      cost: 0,
    };
    add(entry, row);
    labels.set(id, entry);
  }

  return {
    days,
    since,
    bucket,
    extensions: described,
    naps: naps.byKey,
    totals: [...totals.values()].sort((a, b) => b.calls - a.calls || b.requests - a.requests),
    series: [...series.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)),
    busiest,
    labels: [...labels.values()],
  } satisfies UsageReport;
});

/**
 * The naps in the counts, as the viewer may see them. A nap they cannot open shows only who owns
 * it, under a stand-in key, so its name and title stay private; a nap that is gone, as deleted.
 */
const describeNaps = Effect.fnUntraced(function* (slugs: Array<string>, email: string) {
  const db = yield* Database;
  const rows = slugs.length
    ? yield* db.all<{
        slug: string;
        title: string;
        createdByEmail: string;
        visibility: string;
        invited: number;
      }>(
        `SELECT s.slug, s.title, s.created_by_email AS createdByEmail, s.visibility,
                EXISTS (SELECT 1 FROM site_viewers v
                        WHERE v.site_slug = s.slug AND lower(v.email) = lower(?)) AS invited
         FROM sites s, json_each(?) j WHERE s.slug = j.value`,
        email,
        JSON.stringify(slugs),
      )
    : [];
  const people = new Map(
    (yield* listPeople([...new Set(rows.map((row) => row.createdByEmail.toLowerCase()))])).map(
      (person) => [person.email.toLowerCase(), person.name],
    ),
  );
  const found = new Map(rows.map((row) => [row.slug, row]));
  const keys = new Map<string, string>();
  const byKey: Record<string, UsageNap> = {};
  let hidden = 0;
  for (const slug of [...slugs].sort()) {
    const row = found.get(slug);
    if (!row) {
      const key = `deleted:${++hidden}`;
      keys.set(slug, key);
      byKey[key] = { slug: "", title: null, owner: null, state: "deleted" };
      continue;
    }
    const owner = people.get(row.createdByEmail.toLowerCase()) ?? nameFromEmail(row.createdByEmail);
    const open =
      row.visibility === "everyone" ||
      isSameEmail(row.createdByEmail, email) ||
      (row.visibility === "selected" && Boolean(row.invited));
    if (open) {
      keys.set(slug, slug);
      byKey[slug] = { slug, title: row.title, owner, state: "open" };
    } else {
      const key = `private:${++hidden}`;
      keys.set(slug, key);
      byKey[key] = { slug: "", title: null, owner, state: "private" };
    }
  }
  return { keys, byKey };
});
