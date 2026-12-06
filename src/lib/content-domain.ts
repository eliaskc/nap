import { Effect } from "effect";
import { artifactPath, type NapPlace } from "~/lib/nap-urls";
import { findRedirect } from "~/lib/rekey";
import { Database } from "~/server/database";
import { failText, redirect } from "~/server/http";

/**
 * A separate content domain (napConfig.contentDomain): naps on their own host run at
 * <name>.<content>, a registrable domain of their own, so their cookies cannot reach the root's
 * site. People see them at <root>/<name>, which frames that host (host-sessions.ts).
 */

/**
 * <name>.<root>/<path>?<query> on a deployment with a separate content domain, where naps on
 * their own host were once. Every nap is at <root>/<name> now. Old names follow nap_redirects.
 * Nothing is served here. Access protects <name>.<root> as before, so only people who signed in
 * learn whether a name exists.
 */
export const redirectFromOldHost = Effect.fn("redirectFromOldHost")(function* (
  slug: string,
  request: Request,
  place: NapPlace,
) {
  // A service worker that a nap installed here before the move, checking for its update. It
  // could keep serving the nap's old code on this host from its cache: give it no update, and
  // have the browser clear this origin, which unregisters it.
  if (request.headers.get("service-worker") === "script") {
    return new Response("Not found", {
      status: 404,
      headers: { "clear-site-data": '"storage"', "cache-control": "no-store" },
    });
  }
  const url = new URL(request.url);
  const db = yield* Database;
  const exists = (name: string) =>
    Effect.map(db.first("SELECT 1 AS found FROM sites WHERE slug = ?", name), Boolean);
  const name = (yield* exists(slug)) ? slug : yield* findRedirect(slug);
  if (!name) return yield* failText(404, "Nap not found", { "cache-control": "no-store" });

  const rest = url.pathname === "/" ? "" : url.pathname;
  const preserveMethod = request.method !== "GET" && request.method !== "HEAD";
  return redirect(
    `https://${place.rootDomain}${artifactPath(name)}${rest}${url.search}`,
    preserveMethod ? 307 : 302,
  );
});
