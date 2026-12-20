import { Effect, Predicate } from "effect";
import { objectKey } from "~/lib/nap-server";
import { Storage, tryStorage } from "~/server/storage";

/** The file in a site's live version that sets what Nap does for it. */
export const MANIFEST_PATH = "nap.json";
const MAX_HOSTS = 20;
const HOST_PATTERN = /^(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const MAX_DATA_SITES = 20;
const MAX_DATA_COLLECTIONS = 20;
const MAX_SERVERS = 20;
/** A channel name, with `*` for any run of characters: "game-*", "lobby", "*". */
const SERVER_PATTERN = /^[A-Za-z0-9_*-]{1,64}$/;
/** A JavaScript file in the upload: "server.js", "server/game.mjs". */
const SERVER_PATH = /^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._/-]{1,200}\.m?js$/;
export const SLUG_PATTERN = /^[a-z0-9-]{1,32}$/;
export const COLLECTION_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/;

export type SiteManifest = {
  /** Hosts its pages may fetch through Nap: "api.example.com", "*.example.org". */
  fetch: string[];
  /**
   * Hosts its pages may load from and connect to in the browser, with the network rule on
   * (network.ts): "api.example.com", "*.example.org".
   */
  network: string[];
  /**
   * "sealed": true, for a nap in the frame that shows data limited to a group: its pages reach
   * only Nap and the instance's allowed hosts, and only sealed naps get group-limited data from
   * extensions. Needs the network rule (network.ts).
   */
  sealed: boolean;
  /** A single-page app: paths without a file serve the root index.html. */
  spa: boolean;
  /** Other sites whose pages may use its collections: source slug -> collection names. */
  data: { allow: Record<string, string[]> };
  /**
   * Channel servers: channel name pattern -> the JavaScript file in the upload that runs for
   * those channels on Nap (see site-channel.ts). The first matching pattern wins.
   */
  servers: Array<{ channels: string; path: string }>;
  /**
   * "crossOriginIsolated": true, for a nap on its own host whose pages need cross-origin
   * isolation (SharedArrayBuffer, threads in WebAssembly). Nap's page and the nap's files then
   * send the headers that make the framed nap cross-origin isolated, where browsers allow it.
   */
  crossOriginIsolated: boolean;
  /**
   * "comments": false turns Nap's comments off for a nap in the frame: no comments in the Nap
   * bar, no comments script in its pages, and the comments API answers 404. On by default.
   */
  comments: boolean;
};

/** What a version without nap.json gets. */
export const EMPTY_MANIFEST: SiteManifest = {
  fetch: [],
  network: [],
  sealed: false,
  spa: false,
  data: { allow: {} },
  servers: [],
  crossOriginIsolated: false,
  comments: true,
};

/** Manifests per site version. Versions are immutable, so an entry never goes stale. */
const byVersion = new Map<string, SiteManifest>();

/**
 * Reads nap.json from a version. A missing file or one that is not JSON means the defaults; a
 * storage failure is a StorageError, never cached, so a hiccup cannot stick to a version.
 */
export const siteManifest = Effect.fnUntraced(function* (slug: string, version: string) {
  const key = `${slug}/${version}`;
  const cached = byVersion.get(key);
  if (cached) return cached;

  const storage = yield* Storage;
  const object = yield* storage.get(objectKey(slug, version, MANIFEST_PATH));
  const manifest = object
    ? parseManifest(parseJson(yield* tryStorage(() => object.text())))
    : EMPTY_MANIFEST;
  if (byVersion.size > 500) byVersion.clear();
  byVersion.set(key, manifest);
  return manifest;
});

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function parseManifest(value: unknown): SiteManifest {
  if (!value || typeof value !== "object") return EMPTY_MANIFEST;
  const raw = value as {
    fetch?: unknown;
    network?: unknown;
    sealed?: unknown;
    spa?: unknown;
    data?: unknown;
    servers?: unknown;
    crossOriginIsolated?: unknown;
    comments?: unknown;
  };
  return {
    fetch: parseHosts(raw.fetch),
    network: parseHosts(raw.network),
    sealed: raw.sealed === true,
    spa: raw.spa === true,
    data: { allow: parseDataAllow(raw.data) },
    servers: parseServers(raw.servers),
    crossOriginIsolated: raw.crossOriginIsolated === true,
    comments: raw.comments !== false,
  };
}

/** `{ "<channel pattern>": "<path>" }`, keeping only valid patterns and paths. */
function parseServers(servers: unknown) {
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) return [];
  return Object.entries(servers)
    .filter(
      (entry): entry is [string, string] =>
        SERVER_PATTERN.test(entry[0]) &&
        typeof entry[1] === "string" &&
        SERVER_PATH.test(entry[1].replace(/^\/+/, "")),
    )
    .slice(0, MAX_SERVERS)
    .map(([channels, path]) => ({ channels, path: path.replace(/^\/+/, "") }));
}

/** The server file that runs for `channel`, if the manifest names one. */
export function serverFor(manifest: SiteManifest, channel: string) {
  return manifest.servers.find(({ channels }) => matchesPattern(channels, channel))?.path ?? null;
}

/** SERVER_PATTERN allows no regex characters but `*`, which matches any run of characters. */
function matchesPattern(pattern: string, name: string) {
  let p = 0;
  let n = 0;
  let star = -1;
  let mark = 0;
  while (n < name.length) {
    if (p < pattern.length && pattern[p] !== "*" && pattern[p] === name[n]) {
      p++;
      n++;
    } else if (p < pattern.length && pattern[p] === "*") {
      star = p++;
      mark = n;
    } else if (star !== -1) {
      p = star + 1;
      n = ++mark;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") p++;
  return p === pattern.length;
}

/** `{ "allow": { "<site>": ["<collection>", ...] } }`, keeping only valid names. */
function parseDataAllow(data: unknown) {
  const allow: Record<string, string[]> = {};
  const raw = data && typeof data === "object" ? (data as { allow?: unknown }).allow : undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return allow;
  for (const [slug, names] of Object.entries(raw).slice(0, MAX_DATA_SITES)) {
    if (!SLUG_PATTERN.test(slug) || !Array.isArray(names)) continue;
    const collections = [
      ...new Set(names.filter(Predicate.isString).filter((name) => COLLECTION_PATTERN.test(name))),
    ].slice(0, MAX_DATA_COLLECTIONS);
    if (collections.length) allow[slug] = collections;
  }
  return allow;
}

/** Why a version with this nap.json cannot be published as `kind`, or null. */
export function sealedConflict(manifest: SiteManifest, kind: string) {
  if (!manifest.sealed) return null;
  if (kind !== "artifact") {
    return '"sealed": true is only for naps in Nap\'s frame: a nap on its own host cannot be sealed.';
  }
  const lists = [
    manifest.network.length ? '"network"' : "",
    manifest.fetch.length ? '"fetch"' : "",
    Object.keys(manifest.data.allow).length ? '"data.allow"' : "",
  ].filter(Boolean);
  if (!lists.length) return null;
  return `A sealed nap cannot have ${lists.join(" or ")} in nap.json: it sends nothing anywhere. Remove ${lists.length > 1 ? "them" : "it"}, or remove "sealed".`;
}

/** "fetch" and "network": hosts, a wildcard only as the first label, no schemes or ports. */
export function parseHosts(value: unknown) {
  return Array.isArray(value)
    ? value
        .filter(Predicate.isString)
        .map((host) => host.trim().toLowerCase())
        .filter((host) => HOST_PATTERN.test(host) && host.length <= 253)
        .slice(0, MAX_HOSTS)
    : [];
}
