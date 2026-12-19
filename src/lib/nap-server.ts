import { asleep, lastActive, sleep } from "~/lib/sleep";
import { editPermission } from "~/lib/edit-permission";
import { env } from "cloudflare:workers";
import { Effect } from "effect";
import { napTypeOf, type NapType } from "~/lib/nap-types";
import { Database } from "~/server/database";

export type Identity = {
  email: string;
  name: string;
};

export type SiteRecord = {
  slug: string;
  kind: "site" | "artifact";
  /** "page" or "dashboard" (nap-types.ts). */
  type: NapType;
  /** The site's source is in a Nap source repo; dashboard uploads are off. */
  hasSource: boolean;
  title: string;
  createdByEmail: string;
  updatedByEmail: string;
  currentVersion: string;
  sortOrder: number;
  theme: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  /** How many people other than the owner have opened it. */
  visitorCount: number;
  /**
   * Visits by people other than the owner (opens within 30 minutes count once, a dashboard once
   * per person). Most popular on the dashboard ranks by this.
   */
  viewCount: number;
  authorDisplayName: string | null;
  authorUsername: string | null;
  visibility: "everyone" | "private" | "selected";
  /** Only for the owner. Empty for everyone else. */
  viewerEmails: Array<string>;
  editors: Array<string>;
  everyoneCanEdit: boolean;
  canEdit: boolean;
  asleep: boolean;
  canWake: boolean;
  /** Unused since every site shared with everyone shows on the dashboard. */
  listed: boolean;
  /** Framed under the Nap toolbar. */
  toolbar: boolean;
  /** The caller is in the invite list. */
  invited: boolean;
  /** When the caller last opened it. */
  visitedAt: string | null;
};

/**
 * Who sent the request: the email Access proved (checked against its JWT in production, by
 * checkRootAccess in src/worker.ts) or a nap host's session. Local stages, which have no Access,
 * also take x-nap-dev-email and fall back to a test person; production never does.
 */
export function getIdentity(request?: Request): Identity {
  const local = !(env as { NAP_ACCESS_AUD?: string }).NAP_ACCESS_AUD;
  const email =
    request?.headers.get("cf-access-authenticated-user-email") ??
    (local ? (request?.headers.get("x-nap-dev-email") ?? "elias@example.test") : null);
  if (!email) throw new Error("No identity on this request: it did not come through Access.");

  const name = request?.headers.get("cf-access-authenticated-user-name") ?? prettifyEmail(email);
  return { email, name };
}

/**
 * Creates the profile on first use and records that the person used Nap through Access. A new
 * profile has no name: the welcome page asks for it (src/lib/profiles.ts). Agent
 * tokens stop working when their owner has not been seen for 30 days. Call this only for
 * requests that Access protects, never from the agent API or draft uploads.
 */
export const ensureProfile = Effect.fn("ensureProfile")(function* (identity: Identity) {
  const db = yield* Database;
  yield* db.run(
    `INSERT INTO profiles (email, avatar_color, last_seen_at)
     VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
     ON CONFLICT(email) DO UPDATE SET last_seen_at = excluded.last_seen_at
     WHERE profiles.last_seen_at IS NULL
        OR profiles.last_seen_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 hour')`,
    identity.email,
    colorFromEmail(identity.email),
  );
});

/**
 * The person behind an Access-protected request, with their profile created or touched. Never
 * for paths that Access bypasses.
 */
export const signedIn = Effect.fn("signedIn")(function* (request: Request) {
  const identity = getIdentity(request);
  yield* ensureProfile(identity);
  return identity;
});

/**
 * What the caller may see on the dashboard:
 * - their own sites and artifacts, listed or not;
 * - sites shared with everyone;
 * - sites and artifacts that invite them;
 * - artifacts shared with everyone that they have opened.
 * Other artifacts shared with everyone are not listed until opened: they are shared by link.
 */
export const listSites = Effect.fn("listSites")(function* (identity: Identity) {
  const db = yield* Database;
  const results = yield* db.all<{
    slug: string;
    kind: "site" | "artifact";
    type: string;
    hasSource: number;
    title: string;
    createdByEmail: string;
    updatedByEmail: string;
    currentVersion: string;
    sortOrder: number;
    themeJson: string;
    createdAt: string;
    updatedAt: string;
    visitorCount: number;
    viewCount: number;
    authorDisplayName: string | null;
    authorUsername: string | null;
    visibility: "everyone" | "private" | "selected";
    listed: number;
    toolbar: number;
    invited: number;
    viewerEmails: string | null;
    editors: string | null;
    everyoneCanEdit: number;
    canEdit: number;
    lastActiveAt: string;
    visitedAt: string | null;
  }>(
    `WITH mine AS (
         SELECT site_slug FROM site_viewers WHERE lower(email) = lower(?1)
       ),
       visits AS (
         SELECT site_slug, visited_at FROM site_visits WHERE email = lower(?1)
       )
       SELECT
        sites.slug,
        sites.kind,
        sites.type,
        sites.source_repo IS NOT NULL AS hasSource,
        sites.title,
        sites.created_by_email AS createdByEmail,
        sites.updated_by_email AS updatedByEmail,
        sites.current_version AS currentVersion,
        sites.sort_order AS sortOrder,
        sites.theme_json AS themeJson,
        ${lastActive} AS lastActiveAt, sites.created_at AS createdAt,
        sites.updated_at AS updatedAt,
        (SELECT count(*) FROM site_visits
         WHERE site_visits.site_slug = sites.slug
           AND site_visits.email <> lower(sites.created_by_email)) AS visitorCount,
        (SELECT coalesce(sum(visit_count), 0) FROM site_visits
         WHERE site_visits.site_slug = sites.slug
           AND site_visits.email <> lower(sites.created_by_email)) AS viewCount,
        profiles.display_name AS authorDisplayName,
        profiles.username AS authorUsername,
        sites.visibility, sites.everyone_can_edit AS everyoneCanEdit,
        ${editPermission("?1")} AS canEdit,
        CASE WHEN lower(sites.created_by_email) = lower(?1) THEN
          (SELECT json_group_array(lower(email)) FROM site_viewers WHERE site_viewers.site_slug = sites.slug AND role='editor') END AS editors,
        sites.listed,
        sites.toolbar,
        sites.slug IN (SELECT site_slug FROM mine) AS invited,
        CASE WHEN lower(sites.created_by_email) = lower(?1) THEN
          (SELECT json_group_array(lower(email)) FROM site_viewers WHERE site_viewers.site_slug = sites.slug)
        END AS viewerEmails,
        visits.visited_at AS visitedAt
      FROM sites
      LEFT JOIN profiles ON profiles.email = sites.updated_by_email
      LEFT JOIN visits ON visits.site_slug = sites.slug
      WHERE lower(sites.created_by_email) = lower(?1)
         OR (sites.visibility = 'selected' AND sites.slug IN (SELECT site_slug FROM mine))
         OR (sites.visibility = 'everyone' AND (sites.kind = 'site' OR visits.site_slug IS NOT NULL))
      ORDER BY sites.sort_order ASC, sites.created_at ASC`,
    identity.email,
  );

  return results.map(
    (row): SiteRecord => ({
      slug: row.slug,
      kind: row.kind,
      type: napTypeOf(row.type),
      hasSource: Boolean(row.hasSource),
      title: row.title,
      createdByEmail: row.createdByEmail,
      updatedByEmail: row.updatedByEmail,
      currentVersion: row.currentVersion,
      sortOrder: row.sortOrder,
      theme: safeJson(row.themeJson),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      visitorCount: row.visitorCount,
      viewCount: row.viewCount,
      authorDisplayName: row.authorDisplayName,
      authorUsername: row.authorUsername,
      visibility: row.visibility,
      editors: row.editors ? (JSON.parse(row.editors) as Array<string>) : [],
      everyoneCanEdit: Boolean(row.everyoneCanEdit),
      canEdit: Boolean(row.canEdit),
      asleep: asleep(row.lastActiveAt),
      canWake: sleep?.wake !== "editors" || Boolean(row.canEdit),
      viewerEmails: row.viewerEmails ? (JSON.parse(row.viewerEmails) as Array<string>) : [],
      listed: Boolean(row.listed),
      toolbar: Boolean(row.toolbar),
      invited: Boolean(row.invited),
      visitedAt: row.visitedAt,
    }),
  );
});

export function slugify(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 32);
}

export function objectKey(slug: string, version: string, path: string) {
  return `sites/${slug}/versions/${version}/${path.replace(/^\/+/, "")}`;
}

function safeJson(value: string) {
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function prettifyEmail(email: string) {
  const local = email.split("@")[0] ?? email;
  return local
    .split(/[._-]/g)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function colorFromEmail(email: string) {
  let hash = 0;
  for (const char of email) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return `hsl(${hash} 70% 48%)`;
}
