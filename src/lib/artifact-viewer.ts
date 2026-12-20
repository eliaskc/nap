import { allowedHosts, isSealed, networkPolicy, networkRule, sealedHeaders } from "~/lib/network";
import { canEditSite } from "~/lib/site-access";
import { meResponse, peopleResponse } from "~/lib/welcome";
import { NAP_NAME } from "~/nap.config";
import { Effect } from "effect";
import { handleSiteCommentsRequest } from "~/lib/comments";
import { ensureProfile, getIdentity, objectKey, type Identity } from "~/lib/nap-server";
import { chosenTheme, toolbarPage } from "~/lib/nap-toolbar";
import { handleVisitorAccessRequest, visitorRequestState } from "~/lib/access-requests";
import { sleep, sleepDays, recordActivity, lastActive, asleep } from "~/lib/sleep";
import { asleepPage, noAccessHeaders, noAccessPage } from "~/lib/no-access-page";
import { findRedirect } from "~/lib/rekey";
import type { ArtifactRoute } from "~/lib/artifact-routes";
import {
  artifactPath,
  isLocalHostname,
  napHostOrigin,
  napUrl,
  type NapPlace,
} from "~/lib/nap-urls";
import { handleNotifyRequest } from "~/lib/notifications";
import { handleSiteAccessRequest } from "~/lib/site-access";
import { handleSiteDataRequest } from "~/lib/site-data";
import { handleSiteFilesRequest } from "~/lib/site-files";
import { serveSiteDataClient, serveSlidesShell, serveVoiceEngine } from "~/lib/site-data-client";
import { handleLiveRequest, publishChange } from "~/lib/site-live";
import { handleChannelRequest } from "~/lib/site-channel";
import { handleRtcRequest } from "~/lib/site-rtc";
import { handleSiteFetch } from "~/lib/site-fetch";
import { EXTENSIONS, GROUPS } from "~/lib/extension-registry";
import { handleExtensionRequest } from "~/lib/extensions";
import { frameScript } from "~/lib/frame-script";
import { mintHostEntry } from "~/lib/host-sessions";
import { siteManifest } from "~/lib/site-manifest";
import { fileHeaders, findViewableNap, getNapFile, normalizeRequestPath } from "~/lib/site-serving";
import { serveShareWidget } from "~/lib/share-widget";
import { findVersion, listVersions, restoreVersion } from "~/lib/versions";
import { Database } from "~/server/database";
import {
  fail,
  failText,
  fetchSite,
  json,
  noStore,
  readJsonObject,
  recoverHttpError,
  redirect,
  requireJsonBody,
  requireSameSite,
} from "~/server/http";
import { inBackground, Settings } from "~/server/platform";
import { Storage } from "~/server/storage";
import { recordVisit } from "~/lib/visits";
import { randomString, sha256Hex } from "~/server/tokens";
import COMMENTS_FRAME_SOURCE from "virtual:nap-comments-frame";

/**
 * Naps live at <root>/<name>: a random id, or a name the owner chose. (The code calls these
 * artifacts, the older word; naps on their own host are kind "site", see site-serving.ts.) Old
 * names (nap_redirects) redirect to the current one, and so do old links to <root>/artifact/<id>.
 *
 * A nap on its own host is at <root>/<name> too. This page frames its host, <name>.<content>,
 * which is its own origin, and opens a session there (host-sessions.ts). The rest of this comment
 * is about naps in Nap's frame.
 *
 * The name is the first path segment on the root domain, next to Nap's own routes, which always
 * win (see artifact-routes.ts).
 *
 * The page there is the Nap bar with a sandboxed iframe, or only the iframe when the owner turned
 * the bar off. The nap's code only ever runs in the frame. The sandbox has no allow-same-origin,
 * so the nap runs in an opaque origin: it cannot read the dashboard, other naps, or their
 * storage, even though they share a host.
 *
 * Requests from an opaque origin may not carry the Access cookie, so the frame does not use it.
 * Each page load makes a frame token, and the frame loads everything from
 * <root>/_nap/frame/<token>/: files, /_nap/client.js, /_nap/me, and /_nap/data. Access bypasses
 * that path. The Worker checks the token, and the person's access to the artifact, on every
 * request. The token is in the frame's URL only, never in the address bar.
 *
 * Paths:
 *   /<slug>[/<path>]                    the page (Access)
 *   /<slug>/_nap/access                 the share button's API (Access)
 *   /<slug>/_nap/comments               the comments API for the Nap bar (Access)
 *   /<slug>/_nap/versions               the history button's API (Access)
 *   /<slug>/_nap/frame                  renews the frame token while the page is open (Access)
 *   /<slug>/_nap/host                   a nap on its own host: a new entry token for its host
 *                                       (Access, see host-sessions.ts)
 *   /artifact/<slug>[/<path>]           old links: redirect to /<slug>[/<path>]
 *   /_nap/frame/<token>/<path>          the artifact's files (token)
 *   /_nap/frame/<token>/_nap/ext/<name>/<path>
 *                                       the deployment's extensions (token)
 *   /_nap/frame/<token>/_nap/version/<id>/<path>
 *                                       an earlier version's files, for the history preview
 */

export const FRAME_PREFIX = "/_nap/frame/";
const FRAME_TOKEN_HOURS = 12;
/** No allow-same-origin and no allow-top-navigation. */
export const FRAME_SANDBOX =
  "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

/**
 * A sealed nap's frame (network.ts): no popups, so no window it could send data to. Links to
 * other sites ask the person first (nap:open in nap-toolbar.ts). Forms post only where
 * form-action lets them; modals are local; downloads of its own files and blob: URLs are local,
 * and a download from another host is a navigation of the frame, which Nap's page (frame-src)
 * and Connection-Allowlist block.
 */
export const SEALED_SANDBOX = "allow-scripts allow-forms allow-modals allow-downloads";

/**
 * The frame of a nap on its own host. Its origin is its own (allow-same-origin): another origin
 * than Nap's page, so it cannot reach this page or the dashboard. Pointer lock for games. It may
 * navigate the tab after a click, as a link with target=_top does; never without one.
 */
export const HOST_FRAME_SANDBOX =
  "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-pointer-lock allow-orientation-lock allow-presentation allow-top-navigation-by-user-activation";

const FRAME_ROUTE = /^\/_nap\/frame\/([A-Za-z0-9_-]{32,64})(\/.*)?$/;
const VERSION_ROUTE = /^\/_nap\/version\/([0-9a-f-]{36})(\/.*)?$/;

export function isFramePath(pathname: string) {
  return pathname.startsWith(FRAME_PREFIX);
}

const wakeNap = Effect.fn("wakeNap")(function* (request: Request, { slug, rest }: ArtifactRoute) {
  if (request.method !== "POST")
    return yield* fail(405, "Method not allowed", {}, { allow: "POST" });
  yield* requireSameSite(request);
  if (fetchSite(request) !== "same-origin") return yield* fail(403, "Forbidden");
  const { email } = getIdentity(request);
  const access = yield* findViewableNap(slug, email);
  if (access.status === "denied" || access.status === "missing")
    return yield* fail(404, "Not found");
  if (sleep?.wake === "editors" && !(yield* canEditSite(slug, email)))
    return yield* fail(403, "Forbidden");
  if (access.status === "asleep") {
    const db = yield* Database;
    yield* db.run(
      `UPDATE sites SET last_active_at = ?1, woken_at = ?1, woken_by_email = ?2
      WHERE slug = ?3 AND ${lastActive} = ?4`,
      new Date().toISOString(),
      email,
      slug,
      access.nap.lastActiveAt,
    );
  }
  if (rest === "/_nap/wake") return new Response(null, { status: 204, headers: noStore });
  const url = new URL(request.url);
  return redirect(url.pathname + url.search, 303);
});

/** <root>/<slug>[/<path>] (see artifactRoute). Access protects this path. */
export const handleArtifactPage = Effect.fn("handleArtifactPage")(function* (
  request: Request,
  place: NapPlace,
  route: ArtifactRoute,
) {
  const url = new URL(request.url);
  const { slug, rest, base } = route;

  if (rest === "/_nap/wake") return yield* wakeNap(request, route);
  if (rest === "/_nap/access") return yield* handleSiteAccessRequest(slug, request);
  if (rest === "/_nap/access/request" || rest === "/_nap/access/status") {
    return yield* handleVisitorAccessRequest(
      slug,
      rest === "/_nap/access/request" ? "request" : "status",
      request,
      getIdentity(request),
      place,
    );
  }
  if (rest === "/_nap/comments" || rest.startsWith("/_nap/comments/")) {
    return yield* handleSiteCommentsRequest(slug, request, rest.slice("/_nap/comments".length));
  }
  if (rest === "/_nap/versions") return yield* handleArtifactVersionsRequest(slug, request);
  if (rest === "/_nap/frame") return yield* renewFrameToken(slug, request);
  if (rest === "/_nap/host") return yield* renewHostEntry(slug, request);
  if (rest.startsWith("/_nap/")) return yield* failText(404, "Not found");
  // Posting to the page itself lets the browser keep its fragment through the 303.
  if (
    request.method === "POST" &&
    request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")
  ) {
    const form = yield* Effect.promise(() => request.formData().catch(() => null));
    if (form?.get("wake") === "1") return yield* wakeNap(request, route);
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return yield* failText(405, "Method not allowed", { allow: "GET, HEAD" });
  }

  const identity = getIdentity(request);
  const access = yield* findViewableNap(slug, identity.email);
  if (access.status === "missing") {
    // An old name of a nap that was renamed.
    const moved = yield* findRedirect(slug);
    if (moved) return redirect(`${artifactPath(moved)}${rest}${url.search}`);
    return statusPage(404, "Nap not found", "The link is wrong, or it was deleted.", place);
  }
  if (access.status === "asleep") {
    const allowed = sleep?.wake !== "editors" || (yield* canEditSite(slug, identity.email));
    return asleepPage(access.nap, sleepDays, allowed);
  }
  // A nap on its own host, locally: /s/<name>/ has it, in the tab.
  if (access.nap.kind === "site" && place.localOrigin) {
    const target = napUrl(access.nap, place).replace(/\/$/, "");
    return redirect(`${target}${rest || "/"}${url.search}`);
  }
  if (access.status === "denied") {
    const { nap } = access;
    return new Response(
      noAccessPage({
        kind: "artifact",
        title: nap.title,
        visibility: nap.visibility,
        ownerName: nap.ownerName,
        ownerEmail: nap.createdByEmail,
        viewerEmail: identity.email,
        dashboardUrl: place.localOrigin ? "/" : `https://${place.rootDomain}/`,
        signOutUrl: place.localOrigin ? undefined : "/cdn-cgi/access/logout",
        request: yield* visitorRequestState(slug, identity.email),
        accessPath: `${base}/_nap/access`,
        back: url.pathname + url.search,
      }),
      { status: 403, headers: noAccessHeaders(url.origin) },
    );
  }

  // The frame token is written with this person's email, which must have a profile.
  yield* ensureProfile(identity);
  yield* recordActivity(slug, access.nap.lastActiveAt);
  yield* recordVisit(identity.email, access.nap);

  // A nap on its own host: the frame loads it from <name>.<content>, its own origin, with a
  // session there that this page opens (host-sessions.ts).
  if (access.nap.kind === "site") {
    const { nap, isOwner } = access;
    const origin = napHostOrigin(slug, place);
    return toolbarPage({
      title: nap.title,
      owner: nap.ownerName || nap.createdByEmail,
      updatedAt: nap.updatedAt,
      isOwner,
      frameSrc: `${origin}${rest || "/"}${url.search}`,
      accessPath: `${base}/_nap/access`,
      dashboardUrl: "/",
      origin: url.origin,
      artifact: {
        sandbox: HOST_FRAME_SANDBOX,
        base,
        bar: Boolean(nap.toolbar),
        theme: chosenTheme(request),
        host: {
          origin,
          entry: yield* mintHostEntry(slug, identity.email),
          renewPath: `${base}/_nap/host`,
          isolated: (yield* siteManifest(slug, nap.currentVersion)).crossOriginIsolated,
        },
      },
    });
  }
  const token = randomString(32);
  const db = yield* Database;
  yield* db.run(
    `INSERT INTO artifact_frames (token_hash, site_slug, email, expires_at)
     VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+${FRAME_TOKEN_HOURS} hours'))`,
    yield* sha256Hex(token),
    slug,
    identity.email,
  );
  yield* inBackground(
    db
      .run("DELETE FROM artifact_frames WHERE expires_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now')")
      .pipe(Effect.asVoid),
    "Frame token cleanup failed",
  );

  const { nap, isOwner } = access;
  const manifest = yield* siteManifest(slug, nap.currentVersion);
  const sealed = yield* isSealed(slug, nap.kind, manifest);
  return toolbarPage({
    title: nap.title,
    owner: nap.ownerName || nap.createdByEmail,
    updatedAt: nap.updatedAt,
    isOwner,
    frameSrc: `${FRAME_PREFIX}${token}${rest || "/"}${url.search}`,
    accessPath: `${base}/_nap/access`,
    dashboardUrl: "/",
    origin: url.origin,
    artifact: {
      sandbox: sealed ? SEALED_SANDBOX : FRAME_SANDBOX,
      sealed,
      framePath: networkRule() ? `${FRAME_PREFIX}${token}/` : undefined,
      base,
      commentsPath: manifest.comments ? `${base}/_nap/comments` : undefined,
      versionsPath: `${base}/_nap/versions`,
      bar: Boolean(nap.toolbar),
      theme: chosenTheme(request),
    },
  });
});

/**
 * POST <root>/<slug>/_nap/host: a new entry token for the nap's host, for the page at
 * <root>/<slug>, which renews its session there with it (host-sessions.ts). Access protects this
 * path, so only someone Access still lets in, who can still view the nap, gets one.
 */
const renewHostEntry = Effect.fn("renewHostEntry")(function* (slug: string, request: Request) {
  if (request.method !== "POST") {
    return yield* fail(405, "Method not allowed", {}, { allow: "POST" });
  }
  yield* requireSameSite(request);
  const identity = getIdentity(request);
  const access = yield* findViewableNap(slug, identity.email);
  if (access.status !== "allowed" || access.nap.kind !== "site") {
    return yield* fail(404, "Nap not found");
  }
  return json({ token: yield* mintHostEntry(slug, identity.email) }, { headers: noStore });
});

/**
 * POST <root>/<slug>/_nap/frame with { token }: the viewer keeps its frame token alive.
 * Access protects this path, so only someone Access still lets in, who can still view the
 * artifact, extends their own token. 404 when it already ran out: the viewer reloads.
 */
const renewFrameToken = Effect.fn("renewFrameToken")(function* (slug: string, request: Request) {
  if (request.method !== "POST") {
    return yield* fail(405, "Method not allowed", {}, { allow: "POST" });
  }
  yield* requireSameSite(request);
  yield* requireJsonBody(request);
  const body = yield* readJsonObject(request);
  const token = typeof body.token === "string" ? body.token : "";
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) return yield* fail(400, "Pass the frame token");
  const identity = getIdentity(request);
  const access = yield* findViewableNap(slug, identity.email);
  if (access.status !== "allowed") return yield* fail(404, "Nap not found");
  const db = yield* Database;
  const { changes } = yield* db.run(
    `UPDATE artifact_frames
     SET expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+${FRAME_TOKEN_HOURS} hours')
     WHERE token_hash = ? AND site_slug = ? AND lower(email) = lower(?)
       AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    yield* sha256Hex(token),
    slug,
    identity.email,
  );
  if (!changes) return yield* fail(404, "This view has expired");
  return json({ renewed: true }, { headers: noStore });
});

/**
 * <root>/_nap/frame/<token>/<path>. Access bypasses this path: never use getIdentity() here.
 * Every response but a WebSocket's gets the CORS header, errors included.
 */
export const handleFrameRequest = Effect.fn("handleFrameRequest")(function* (request: Request) {
  const url = new URL(request.url);
  const match = url.pathname.match(FRAME_ROUTE);
  if (!match) return withCors(new Response("Not found", { status: 404 }));
  const token = match[1];
  let rest = match[2];
  let prefix = `${FRAME_PREFIX}${token}`;
  // An earlier version, for the history preview. Its pages get their files from below this
  // prefix, and use the same token for everything else (data, comments, the client).
  const versioned = rest?.match(VERSION_ROUTE);
  const previewVersion = versioned?.[1] ?? null;
  if (versioned) {
    prefix += `/_nap/version/${previewVersion}`;
    rest = versioned[2];
  }
  // Relative paths in the artifact need the trailing slash.
  if (!rest) return withCors(redirect(`${prefix}/${url.search}`));

  if (request.method === "OPTIONS") {
    return withCors(
      new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-methods": "GET, HEAD, POST, PUT, PATCH, DELETE",
          "access-control-allow-headers":
            "content-type, if-match, if-none-match, x-nap-fetch-headers, x-nap-file-name",
          "access-control-max-age": "600",
        },
      }),
    );
  }

  const db = yield* Database;
  const frame = yield* db.first<{
    slug: string;
    email: string;
    name: string | null;
    expiresAt: string;
    lastActiveAt: string;
  }>(
    `SELECT ${lastActive} AS lastActiveAt, artifact_frames.site_slug AS slug, artifact_frames.email,
            profiles.display_name AS name, artifact_frames.expires_at AS expiresAt
     FROM artifact_frames JOIN sites ON sites.slug = artifact_frames.site_slug LEFT JOIN profiles ON profiles.email = artifact_frames.email
     WHERE artifact_frames.token_hash = ?
       AND artifact_frames.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    yield* sha256Hex(token),
  );
  if (!frame || asleep(frame.lastActiveAt)) {
    return withCors(
      new Response("This view has expired. Reload the page.", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      }),
    );
  }
  const identity: Identity = { email: frame.email, name: frame.name || frame.email };

  if (rest === "/_nap/client.js") return withCors(serveSiteDataClient());
  if (rest === "/_nap/client-voice.js") return serveVoiceEngine(request);
  if (rest === "/_nap/slides.js") return serveSlidesShell();
  // The share button shows nothing inside a frame. Serve it so pages that include it still load.
  if (rest === "/_nap/share.js") return withCors(serveShareWidget());
  // The comments script for inside the frame (src/comments/frame.ts), built into the Worker.
  if (rest === "/_nap/comments-frame.js") {
    return withCors(
      new Response(COMMENTS_FRAME_SOURCE, {
        headers: {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "public, max-age=300",
          "x-content-type-options": "nosniff",
        },
      }),
    );
  }
  if (rest === "/_nap/me" && request.method === "GET") {
    return withCors(yield* meResponse(identity));
  }
  if (rest === "/_nap/people" && request.method === "GET") {
    return withCors(yield* peopleResponse(request));
  }
  if (rest.startsWith("/_nap/data/")) {
    const path = rest.slice("/_nap/data/".length);
    const slug = frame.slug;
    return withCors(
      yield* recoverHttpError(
        handleSiteDataRequest(slug, request, path, {
          frameIdentity: identity,
          onChange: (collection, change) => publishChange(slug, collection, change),
        }),
      ),
    );
  }
  if (rest === "/_nap/files" || rest.startsWith("/_nap/files/")) {
    return withCors(
      yield* recoverHttpError(
        handleSiteFilesRequest(frame.slug, request, rest.slice("/_nap/files".length), {
          identity,
        }),
      ),
    );
  }
  // A WebSocket response cannot get new headers, and WebSockets do not use CORS.
  // The socket closes when the frame token expires.
  if (rest === "/_nap/live") {
    return yield* handleLiveRequest(frame.slug, request, identity, frame.expiresAt);
  }
  if (rest.startsWith("/_nap/channel/")) {
    const name = rest.slice("/_nap/channel/".length);
    return yield* handleChannelRequest(frame.slug, name, request, identity, frame.expiresAt);
  }
  if (rest === "/_nap/rtc") {
    return withCors(yield* recoverHttpError(handleRtcRequest(frame.slug, request, identity)));
  }
  if (rest === "/_nap/fetch") {
    return withCors(
      yield* recoverHttpError(handleSiteFetch(frame.slug, request, frame.email, { frame: true })),
    );
  }
  if (rest === "/_nap/notify") {
    const { rootDomain, contentDomain } = yield* Settings;
    const local = isLocalHostname(url.hostname) ? url.origin : null;
    return withCors(
      yield* recoverHttpError(
        handleNotifyRequest(
          frame.slug,
          request,
          identity,
          { rootDomain, contentDomain, localOrigin: local },
          {
            frame: true,
          },
        ),
      ),
    );
  }
  if (rest.startsWith("/_nap/ext/")) {
    const path = rest.slice("/_nap/ext/".length);
    return withCors(
      yield* recoverHttpError(
        handleExtensionRequest(EXTENSIONS, frame.slug, request, identity, path, {
          frame: true,
          groups: GROUPS,
        }),
      ),
    );
  }
  if (rest.startsWith("/_nap/")) return withCors(new Response("Not found", { status: 404 }));

  if (request.method !== "GET" && request.method !== "HEAD") {
    return withCors(new Response("Method not allowed", { status: 405 }));
  }

  // Access can change while a page is open. Check it on every request.
  const access = yield* findViewableNap(frame.slug, frame.email);
  if (access.status !== "allowed" || access.nap.kind !== "artifact") {
    return withCors(new Response("Not found", { status: 404 }));
  }

  yield* recordActivity(frame.slug, access.nap.lastActiveAt);
  const normalizedPath = normalizeRequestPath(safeDecode(rest));
  let object: R2ObjectBody | null;
  if (previewVersion) {
    // Previews do not count as visits or loads.
    if (!(yield* findVersion(frame.slug, previewVersion))) {
      return withCors(new Response("Version not found", { status: 404 }));
    }
    const storage = yield* Storage;
    object = yield* storage.get(objectKey(frame.slug, previewVersion, normalizedPath));
  } else {
    // Loading the page counts as a load (getNapFile), the page reloading itself in the frame too.
    object = yield* getNapFile(access.nap, normalizedPath, request);
  }
  if (!object) return withCors(new Response("File not found", { status: 404 }));

  const headers = fileHeaders(object);
  headers.set("x-content-type-options", "nosniff");
  // Sealed or not goes by the live version; an earlier one in the history preview may list hosts.
  const live = yield* siteManifest(frame.slug, access.nap.currentVersion);
  const sealed = yield* isSealed(frame.slug, access.nap.kind, live);
  const place = { url, prefix: `${FRAME_PREFIX}${token}` };
  const hosts = allowedHosts(
    frame.slug,
    previewVersion ? yield* siteManifest(frame.slug, previewVersion) : live,
    sealed,
    networkRule(),
  );
  // Opened outside the viewer, the file still gets an opaque origin.
  headers.set(
    "content-security-policy",
    networkPolicy(
      `sandbox ${sealed ? SEALED_SANDBOX : FRAME_SANDBOX}; frame-ancestors ${url.origin}`,
      place,
      hosts,
      sealed,
      networkRule(),
    ),
  );
  if (sealed)
    for (const [name, value] of Object.entries(sealedHeaders(place, hosts)))
      headers.set(name, value);
  // Links to other sites must not carry the token.
  headers.set("referrer-policy", "same-origin");
  const response = withCors(new Response(object.body, { headers }));

  const contentType = headers.get("content-type") ?? "";
  if (!/^text\/html/i.test(contentType) || request.method === "HEAD") return response;
  if (!/charset=/i.test(contentType)) {
    response.headers.set("content-type", "text/html; charset=utf-8");
  }
  // "comments": false in the live version's nap.json: no comments script in its pages.
  return rewriteArtifactHtml(response, prefix, url.origin, live.comments, sealed);
});

/**
 * Root paths such as `/app.js` would leave the frame's folder. Point src, href, action, and poster
 * attributes below it. Script-built URLs are not changed: artifacts should use relative paths.
 * Adds the frame script (frameScript) and, unless the nap's nap.json turns comments off, the
 * comments script (src/comments/frame.ts) before everything else in the page.
 */
function rewriteArtifactHtml(
  response: Response,
  prefix: string,
  viewerOrigin: string,
  comments: boolean,
  sealed: boolean,
) {
  const script =
    `<script>${frameScript(prefix, viewerOrigin, { memoryStorage: true, inlineIcons: false, sealed })}</script>` +
    (comments
      ? `<script src="${prefix}/_nap/comments-frame.js" data-viewer="${viewerOrigin}" data-prefix="${prefix}" defer></script>`
      : "");
  let injected = false;
  const rootPath = (name: string) => ({
    element(element: Element) {
      const value = element.getAttribute(name);
      if (!value || !value.startsWith("/") || value.startsWith("//")) return;
      if (value === prefix || value.startsWith(`${prefix}/`)) return;
      element.setAttribute(name, prefix + value);
    },
  });
  return new HTMLRewriter()
    .on("*", {
      // The first element: inside <html>, <head>, or <body>, else before it (a fragment).
      element(element) {
        if (injected) return;
        injected = true;
        if (["html", "head", "body"].includes(element.tagName)) {
          element.prepend(script, { html: true });
        } else {
          element.before(script, { html: true });
        }
      },
    })
    .on("[src]", rootPath("src"))
    .on("[href]", rootPath("href"))
    .on("[action]", rootPath("action"))
    .on("[poster]", rootPath("poster"))
    .onDocument({
      end(end) {
        if (!injected) end.append(script, { html: true });
      },
    })
    .transform(response);
}

/**
 * /<slug>/_nap/versions, for the history button in the Nap bar (Access).
 * GET lists the versions, newest first. POST { version, expectedCurrentVersion } makes one live.
 */
const handleArtifactVersionsRequest = Effect.fnUntraced(function* (slug: string, request: Request) {
  const identity = getIdentity(request);
  const access = yield* findViewableNap(slug, identity.email);
  if (access.status === "missing" || access.status === "denied")
    return yield* fail(404, "Not found");

  if (request.method === "GET") {
    const db = yield* Database;
    const site = yield* db.first<{ hasSource: number }>(
      "SELECT source_repo IS NOT NULL AS hasSource FROM sites WHERE slug = ?",
      slug,
    );
    return json(
      {
        versions: yield* listVersions(slug),
        canEdit: yield* canEditSite(slug, identity.email),
        hasSource: Boolean(site?.hasSource),
      },
      { headers: noStore },
    );
  }
  if (request.method === "POST") {
    yield* requireSameSite(request);
    yield* requireJsonBody(request);
    yield* ensureProfile(identity);
    const body = yield* readJsonObject(request);
    return yield* restoreVersion(identity.email, slug, body);
  }
  return yield* fail(405, "Method not allowed");
});

function withCors(response: Response) {
  // The frame's origin is opaque ("null"), so its own fetches and module scripts are
  // cross-origin. The token in the path is the credential, not a cookie.
  const result = new Response(response.body, response);
  result.headers.set("access-control-allow-origin", "*");
  // nap.fetch tells Nap's own errors from the upstream's by these.
  result.headers.set(
    "access-control-expose-headers",
    "x-nap-fetch, x-nap-fetch-url, x-nap-set-cookie",
  );
  return result;
}

function safeDecode(path: string) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function statusPage(status: number, title: string, message: string, place: NapPlace) {
  const dashboard = place.localOrigin ? "/" : `https://${place.rootDomain}/`;
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${text(title)} · ${text(NAP_NAME)}</title>
<style>
  :root { color-scheme: light dark; }
  body { display: grid; min-height: 100vh; margin: 0; place-items: center; font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 28rem; padding: 24px; text-align: center; }
  h1 { font-size: 18px; font-weight: 600; }
  p { opacity: .7; }
  a { color: inherit; }
</style>
</head>
<body><main><h1>${text(title)}</h1><p>${text(message)}</p><a href="${text(dashboard)}">Go to ${text(NAP_NAME)}</a></main></body>
</html>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      },
    },
  );
}

function text(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
