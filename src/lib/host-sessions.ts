import { Effect } from "effect";
import { artifactPath } from "~/lib/nap-urls";
import { findViewableNap } from "~/lib/site-serving";
import { Database } from "~/server/database";
import { failText } from "~/server/http";
import { inBackground } from "~/server/platform";
import { randomString, sha256Hex } from "~/server/tokens";
import { NAP_NAME } from "~/nap.config";

/**
 * Sessions on the hosts of naps that have one (kind "site"): <name>.<content>.
 *
 * People see these naps at <root>/<name>. That page (artifact-viewer.ts, Access-protected) frames
 * <name>.<content>, so the nap runs on an origin of its own, with lasting storage, service
 * workers, and real paths, and never on the root's origin. Inside that frame the browser treats
 * the content host as a third party: on a separate content domain, Access's cookie would not be
 * sent, and its login pages refuse to be framed. So Access lets content hosts through
 * (alchemy.run.ts), and the Worker checks a session of its own on every request (gateContentHost).
 *
 * How a frame gets its session:
 * 1. <root>/<name> makes a one-time entry token for the person (mintHostEntry), valid for two
 *    minutes, and puts it in the page.
 * 2. The page POSTs it to <name>.<content>/_nap/enter with fetch (credentials included). Only
 *    the root's origin may call that (CORS, and the Origin header is checked), so a nap cannot
 *    sign someone in to another nap as itself.
 * 3. /_nap/enter spends the token and sets __Host-nap-session: Secure, HttpOnly,
 *    SameSite=None, and Partitioned. Partitioned (CHIPS) is what lets browsers keep it in a
 *    frame on another site: they store it for this host below this top-level site only.
 *    Chrome sends no partitioned cookies with a framed nap's service worker's requests, so the
 *    same session also goes in __Host-nap-worker, without Partitioned: Chrome sends that one
 *    while it allows third-party cookies, and Safari never stores it. It never opens the nap in
 *    a tab (top-level pages there go to <root>/<name>), only its requests and frames.
 * 4. The page loads the frame. Every request there carries the cookie.
 * The page renews the session while it is open (POST <root>/<name>/_nap/host, then step 2).
 *
 * Browsers without partitioned cookies (Safari before 26.2) open the nap in the tab instead: the
 * page sends the token by a top-level form POST to /_nap/enter, which sets the same cookie as a
 * first-party one and redirects to the nap.
 *
 * The cookie is ambient: other pages in the same partition, such as other naps (same site) and
 * naps in Nap's frame (opaque origins on the root), could make requests that carry it. So only
 * the nap's own pages may use its host: requests other than navigations must be same-origin, and
 * WebSockets must come from the host's origin.
 */

export const HOST_SESSION_COOKIE = "__Host-nap-session";
/** The same session, unpartitioned, for Chrome's service workers (see above). */
export const HOST_WORKER_COOKIE = "__Host-nap-worker";
export const HOST_SESSION_HOURS = 12;
const ENTRY_MINUTES = 2;
const TOKEN = /^[A-Za-z0-9_-]{32,64}$/;
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

/** Headers that say who someone is. On content hosts only the session does. */
const IDENTITY_HEADERS = [
  "cf-access-authenticated-user-email",
  "cf-access-authenticated-user-name",
  "cf-access-jwt-assertion",
  "x-nap-dev-email",
];

/** A one-time token that opens a session on the nap's host, for the page at <root>/<name>. */
export const mintHostEntry = Effect.fn("mintHostEntry")(function* (slug: string, email: string) {
  const token = randomString(32);
  const db = yield* Database;
  yield* db.run(
    `INSERT INTO host_entries (token_hash, site_slug, email, expires_at)
     VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+${ENTRY_MINUTES} minutes'))`,
    yield* sha256Hex(token),
    slug,
    email,
  );
  return token;
});

const cleanUp = Effect.fnUntraced(function* () {
  const db = yield* Database;
  yield* db.run(`DELETE FROM host_entries WHERE expires_at < ${NOW}`);
  yield* db.run(`DELETE FROM host_sessions WHERE expires_at < ${NOW}`);
});

/**
 * <name>.<content>/_nap/enter. Only the root's origin may call it: a fetch with CORS from the page
 * at <root>/<name>, or a form POST that opens the nap in the tab. Spends an entry token for this
 * nap and sets the session cookie.
 */
export const handleHostEnter = Effect.fn("handleHostEnter")(function* (
  slug: string,
  request: Request,
  rootOrigin: string,
) {
  const cors = {
    "access-control-allow-origin": rootOrigin,
    "access-control-allow-credentials": "true",
    vary: "origin",
    "cache-control": "no-store",
  };
  if (request.headers.get("origin") !== rootOrigin) {
    return yield* failText(403, "Forbidden", { "cache-control": "no-store" });
  }
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...cors,
        "access-control-allow-methods": "POST",
        "access-control-allow-headers": "content-type",
        "access-control-max-age": "600",
      },
    });
  }
  if (request.method !== "POST") {
    return yield* failText(405, "Method not allowed", { ...cors, allow: "POST" });
  }

  const navigation = request.headers.get("sec-fetch-mode") === "navigate";
  const fields = yield* readFields(request);
  const token = typeof fields.token === "string" ? fields.token : "";
  if (!TOKEN.test(token)) return yield* failText(400, "Pass the entry token", cors);

  const db = yield* Database;
  const entry = yield* db.first<{ email: string }>(
    `DELETE FROM host_entries
     WHERE token_hash = ? AND site_slug = ? AND expires_at > ${NOW}
     RETURNING email`,
    yield* sha256Hex(token),
    slug,
  );
  if (!entry) return yield* failText(403, "This view has expired. Reload the page.", cors);
  const access = yield* findViewableNap(slug, entry.email);
  if (access.status !== "allowed" || access.nap.kind !== "site") {
    return yield* failText(403, "You do not have access to this nap", cors);
  }

  const session = randomString(32);
  yield* db.run(
    `INSERT INTO host_sessions (token_hash, site_slug, email, expires_at)
     VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+${HOST_SESSION_HOURS} hours'))`,
    yield* sha256Hex(session),
    slug,
    entry.email,
  );
  yield* inBackground(cleanUp(), "Host session cleanup failed");

  const cookie = (name: string, partitioned: boolean) =>
    [
      `${name}=${session}`,
      "Path=/",
      `Max-Age=${HOST_SESSION_HOURS * 3600}`,
      "Secure",
      "HttpOnly",
      "SameSite=None",
      ...(partitioned ? ["Partitioned"] : []),
    ].join("; ");
  const headers = new Headers(
    navigation
      ? {
          location: typeof fields.to === "string" && isOwnPath(fields.to) ? fields.to : "/",
          "cache-control": "no-store",
        }
      : cors,
  );
  headers.append("set-cookie", cookie(HOST_SESSION_COOKIE, true));
  headers.append("set-cookie", cookie(HOST_WORKER_COOKIE, false));
  return new Response(null, { status: navigation ? 303 : 204, headers });
});

const readFields = (request: Request) =>
  Effect.promise(async (): Promise<Record<string, unknown>> => {
    const type = request.headers.get("content-type") ?? "";
    try {
      if (type.includes("application/json")) {
        const value: unknown = await request.json();
        return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
      }
      if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/")) {
        return Object.fromEntries(await request.formData());
      }
    } catch {
      // Not what it said it was.
    }
    return {};
  });

/** A path on this host: /..., not //... (another host) or anything with a scheme. */
function isOwnPath(path: string) {
  return path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\");
}

/** The request without any header that says who someone is. */
export function withoutIdentity(request: Request) {
  if (!IDENTITY_HEADERS.some((name) => request.headers.has(name))) return request;
  const headers = new Headers(request.headers);
  for (const name of IDENTITY_HEADERS) headers.delete(name);
  return new Request(request, { headers });
}

/** Valid sessions this isolate saw lately, so a page's files do not each cost a D1 read. */
const recent = new Map<string, { slug: string; email: string; until: number }>();
const RECENT_MS = 60_000;

const findSession = Effect.fnUntraced(function* (token: string, slug: string) {
  const hash = yield* sha256Hex(token);
  const seen = recent.get(hash);
  if (seen && seen.slug === slug && seen.until > Date.now()) return seen.email;
  const db = yield* Database;
  const row = yield* db.first<{ email: string; expiresAt: string }>(
    `SELECT email, expires_at AS expiresAt FROM host_sessions
     WHERE token_hash = ? AND site_slug = ? AND expires_at > ${NOW}`,
    hash,
    slug,
  );
  if (!row) {
    recent.delete(hash);
    return null;
  }
  if (recent.size > 2000) recent.clear();
  const expires = Date.parse(row.expiresAt);
  recent.set(hash, {
    slug,
    email: row.email,
    until: Math.min(Date.now() + RECENT_MS, Number.isNaN(expires) ? 0 : expires),
  });
  return row.email;
});

/** The session tokens in these cookies, the partitioned one first. */
function sessionTokens(request: Request, names: string[]) {
  const found = new Map<string, string>();
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (names.includes(name) && TOKEN.test(value) && !found.has(name)) found.set(name, value);
  }
  return names.flatMap((name) => (found.has(name) ? [found.get(name)!] : []));
}

/**
 * Every request to <name>.<content> but /_nap/enter. Returns the request with the person in the
 * identity header (getIdentity), or fails: requests from other origins with 403, and requests
 * without a session with a way to get one. Fails closed.
 */
export const gateContentHost = Effect.fn("gateContentHost")(function* (
  incoming: Request,
  slug: string,
  rootOrigin: string,
) {
  const request = withoutIdentity(incoming);
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  const mode = request.headers.get("sec-fetch-mode");
  const dest = request.headers.get("sec-fetch-dest");
  const socket = request.headers.get("upgrade")?.toLowerCase() === "websocket";
  const reading = request.method === "GET" || request.method === "HEAD";
  const navigation =
    mode === "navigate" ||
    (!mode &&
      !socket &&
      reading &&
      (dest === "document" || dest === "iframe" || (!dest && acceptsHtml(request))));
  const forbidden = () => failText(403, "Forbidden", { "cache-control": "no-store" });

  // Browsers name the origin on every request that is not a GET or HEAD, on WebSockets, and on
  // CORS requests. Only this host's own pages may use it.
  const ownOrigin = origin !== null && originHost(origin) === url.host;
  if (origin !== null && !ownOrigin) return yield* forbidden();
  if (socket && !ownOrigin) return yield* forbidden();
  if (site) {
    // Other pages may open the nap (a link, the frame at <root>/<name>), but only its own pages
    // may send it anything or read from it.
    if (navigation ? !reading && site !== "same-origin" : site !== "same-origin" && !socket) {
      return yield* forbidden();
    }
    // Nap's own routes are no pages: other pages may not open them either.
    if (navigation && site !== "same-origin" && isNapRoute(url.pathname)) {
      return yield* forbidden();
    }
  } else if (!navigation && !reading && !socket) {
    // No Fetch Metadata: an old browser, or no browser. Writes need the Origin header above.
    if (origin === null) return yield* forbidden();
  }

  // A tab opening the host only counts the partitioned cookie: one set there, when the nap
  // opened in the tab. Chrome would send the unpartitioned one too, but people are meant to be at
  // <root>/<name>.
  const tokens = sessionTokens(
    request,
    navigation && dest === "document"
      ? [HOST_SESSION_COOKIE]
      : [HOST_SESSION_COOKIE, HOST_WORKER_COOKIE],
  );
  let email: string | null = null;
  for (const token of tokens) {
    email = yield* findSession(token, slug);
    if (email) break;
  }
  if (email) {
    const headers = new Headers(request.headers);
    headers.set("cf-access-authenticated-user-email", email);
    return new Request(request, { headers });
  }

  // No session. A tab opening the nap: to its page on the root, which frames it.
  if (navigation && reading && (dest === "document" || !dest)) {
    const path = url.pathname === "/" ? "" : url.pathname;
    return yield* failText(302, "", {
      location: `${rootOrigin}${artifactPath(slug)}${path}${url.search}`,
      "cache-control": "no-store",
    });
  }
  // The frame at <root>/<name> without a session (it ran out, or the browser dropped the
  // cookie): tell that page, which gets a new one or opens the nap in the tab.
  if (navigation && reading) {
    return yield* failText(401, signInPage(rootOrigin), {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; script-src 'unsafe-inline'; frame-ancestors 'self' ${rootOrigin}`,
      // Loads in Nap's page also when that is cross-origin isolated.
      "cross-origin-embedder-policy": "require-corp",
      "cross-origin-resource-policy": "cross-origin",
    });
  }
  return yield* failText(401, "Sign in to open this nap.", { "cache-control": "no-store" });
});

function isNapRoute(path: string) {
  return path.startsWith("/_nap/") && path !== "/_nap/session";
}

function acceptsHtml(request: Request) {
  return (request.headers.get("accept") ?? "").includes("text/html");
}

/** The host of an Origin header; "" for "null" and anything else that is no URL. */
function originHost(origin: string) {
  try {
    return new URL(origin).host;
  } catch {
    return "";
  }
}

function signInPage(rootOrigin: string) {
  return `<!doctype html><meta charset="utf-8"><title>${NAP_NAME.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`)}</title><script>parent.postMessage({type:"nap:host:signin"},${JSON.stringify(rootOrigin)})</script>`;
}
