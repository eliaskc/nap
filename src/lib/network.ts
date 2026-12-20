import { Effect } from "effect";
import { napConfig, type NapConfig } from "../../nap.config.ts";
import { isLocalHostname } from "~/lib/nap-urls";
import { EMPTY_MANIFEST, parseHosts, siteManifest, type SiteManifest } from "~/lib/site-manifest";
import { Database } from "~/server/database";

/**
 * The network rule (README, "Browser connections"): with `network` in the instance's config, a
 * nap's pages may only load from and connect to Nap's endpoints for that nap, the hosts the
 * instance allows for every nap, and the hosts its nap.json lists. Sealed naps get less. Without
 * it, naps are served as before, with no limits.
 */
type Network = NonNullable<NapConfig["network"]>;

// Local suites choose the rule independently of the checkout's instance: "off", or the setting as
// JSON.
const testSetting = import.meta.env?.DEV ? import.meta.env.VITE_NAP_TEST_NETWORK : undefined;
const testNetwork: Network | undefined | null =
  testSetting === "off" ? undefined : testSetting ? (JSON.parse(testSetting) as Network) : null;

/**
 * The instance's network rule, or undefined when it is off. Read on every call, not once at
 * load, so unit tests can choose it the way they choose other settings (napConfig.network).
 */
export function networkRule(): Network | undefined {
  return testNetwork === null ? napConfig.network : testNetwork;
}

/**
 * Where a nap's files come from: below its frame token on Nap's origin (`prefix`, for naps in
 * the frame and draft previews), or its own host (the whole origin). `scripts`: Nap's scripts
 * from elsewhere on its origin, for draft previews, which have no frame token.
 */
export type PolicyPlace = { url: URL; prefix?: string; scripts?: ReadonlyArray<string> };

/** The hosts a nap's pages may use besides Nap's own: none of its own when it is sealed. */
export function allowedHosts(
  slug: string,
  manifest: SiteManifest,
  sealed: boolean,
  config: Network | undefined,
) {
  if (!config) return [];
  const instance = parseHosts(config.allow);
  if (sealed) return instance;
  return [...new Set([...instance, ...parseHosts(config.naps?.[slug]), ...manifest.network])];
}

/**
 * The content-security-policy for a file of a nap: `base` (its sandbox and frame-ancestors) and,
 * with the rule on, where it may load from and connect to. Every file gets it, not only pages:
 * a worker takes the policy of its own script's response.
 *
 * Naps in the frame name their frame token's folder, not 'self': it would allow all of Nap's
 * origin, where the author's own token for the agent API, or a frame token of another of their
 * naps, would take data out. Inline scripts, eval, and blob:/data: stay allowed: bundled
 * single-file pages need them, and blob: workers and data: frames inherit this policy.
 */
export function networkPolicy(
  base: string,
  place: PolicyPlace,
  hosts: ReadonlyArray<string>,
  sealed: boolean,
  config: Network | undefined,
) {
  if (!config) return base;
  const { url, prefix } = place;
  // Local stages run on HTTP, and test servers on any port.
  const local = url.protocol === "http:" && isLocalHostname(url.hostname);
  const own = prefix ? `${url.origin}${prefix}/` : "'self'";
  const sources = [own, ...hosts.map((host) => (local ? `http://${host}:*` : `https://${host}`))];
  // 'self' and https: sources do not cover WebSockets in every browser: name them.
  const ws = local ? "ws" : "wss";
  const sockets = [
    `${ws}://${url.host}${prefix ? `${prefix}/` : ""}`,
    ...hosts.map((host) => `${ws}://${host}${local ? ":*" : ""}`),
  ];
  const list = sources.join(" ");
  return [
    base,
    "default-src 'none'",
    `script-src ${[list, ...(place.scripts ?? []).map((path) => url.origin + path)].join(" ")} 'unsafe-inline' 'unsafe-eval' blob: data:`,
    `style-src ${list} 'unsafe-inline' blob: data:`,
    ...["img", "font", "media", "worker"].map((type) => `${type}-src ${list} blob: data:`),
    `connect-src ${list} ${sockets.join(" ")} blob: data:`,
    `manifest-src ${list}`,
    `frame-src ${list} blob: data:`,
    `form-action ${list}`,
    `base-uri ${own}`,
    // No browser enforces it yet; Chrome gets Connection-Allowlist (sealedHeaders).
    ...(sealed ? ["webrtc 'block'"] : []),
  ]
    .filter(Boolean)
    .join("; ");
}

/**
 * More headers for a sealed nap's files. Chrome's Connection-Allowlist blocks what CSP cannot:
 * WebRTC, the connection a blocked navigation opens to a host anyway, DNS prefetch, and
 * redirects. No DNS prefetch in other browsers either.
 */
export function sealedHeaders(place: PolicyPlace, hosts: ReadonlyArray<string>) {
  const { url, prefix } = place;
  const local = url.protocol === "http:" && isLocalHostname(url.hostname);
  const patterns = [
    `${url.origin}${prefix ?? ""}/*`,
    ...hosts.map((host) => (local ? `http://${host}:*/*` : `https://${host}/*`)),
  ];
  return {
    "connection-allowlist": `(${patterns.map((pattern) => JSON.stringify(pattern)).join(" ")})`,
    "x-dns-prefetch-control": "off",
  };
}

const warned = new Set<string>();

/**
 * Whether a nap is sealed: only with the rule on, and only in Nap's frame. Its nap.json says
 * `"sealed": true`, or the instance lists it (until its next publish says so). Always from the
 * live version: an earlier version previewed with the same frame token is served as sealed too.
 */
export const isSealed = Effect.fnUntraced(function* (
  slug: string,
  kind: string,
  manifest: SiteManifest,
) {
  const network = networkRule();
  if (!network) return false;
  const listed = network.sealed?.includes(slug) ?? false;
  if (kind !== "artifact") {
    if (listed && !warned.has(slug)) {
      warned.add(slug);
      yield* Effect.logWarning(
        "network.sealed lists a nap on its own host, which stays unsealed",
      ).pipe(Effect.annotateLogs({ slug }));
    }
    return false;
  }
  return manifest.sealed || listed;
});

/**
 * isSealed for a nap's live `version`, reading its nap.json only when that can matter (the rule
 * is on, the nap is in the frame). "unknown" when storage fails: each caller decides what is safe
 * then, and none treats it as sealed or as unsealed by accident.
 */
export const liveSealed = Effect.fnUntraced(function* (
  slug: string,
  kind: string,
  version: string,
) {
  if (!networkRule()) return false;
  if (kind !== "artifact") return yield* isSealed(slug, kind, EMPTY_MANIFEST);
  return yield* siteManifest(slug, version).pipe(
    Effect.flatMap((manifest) => isSealed(slug, kind, manifest)),
    Effect.catchTag("StorageError", (error) =>
      Effect.logWarning("Could not read nap.json to tell whether the nap is sealed", error).pipe(
        Effect.annotateLogs({ slug, version }),
        Effect.as("unknown" as const),
      ),
    ),
  );
});

/** liveSealed for a nap by its name, from D1 and its live nap.json, never from what a page says. */
export const sealedNap = Effect.fnUntraced(function* (slug: string) {
  if (!networkRule()) return false;
  const db = yield* Database;
  const nap = yield* db.first<{ kind: string; currentVersion: string }>(
    "SELECT kind, current_version AS currentVersion FROM sites WHERE slug = ?",
    slug,
  );
  if (!nap?.currentVersion) return false;
  return yield* liveSealed(slug, nap.kind, nap.currentVersion);
});

/** Whether `host` is one of `patterns` ("api.example.com", "*.example.org"). */
export function matchesHost(host: string, patterns: ReadonlyArray<string>) {
  return patterns.some((pattern) =>
    pattern.startsWith("*.") ? host.endsWith(pattern.slice(1)) : host === pattern,
  );
}

/**
 * Hosts of <script src> and stylesheet links to other sites in a page, for a warning when they
 * are not allowed. Only those two: they are what a page cannot do without.
 */
export function linkedHosts(html: string) {
  const hosts = new Set<string>();
  for (const tag of html.match(/<(?:script|link)\b[^>]*>/gi) ?? []) {
    const script = /^<script/i.test(tag);
    if (!script && !/\brel\s*=\s*["']?stylesheet\b/i.test(tag)) continue;
    const attribute = script ? "src" : "href";
    const value = new RegExp(`\\b${attribute}\\s*=\\s*["']?((?:https:)?//[^"'\\s>]+)`, "i").exec(
      tag,
    )?.[1];
    if (!value) continue;
    try {
      hosts.add(new URL(value, "https://nap.invalid/").hostname);
    } catch {}
  }
  return [...hosts];
}
