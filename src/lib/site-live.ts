import { DurableObject } from "cloudflare:workers";
import { Effect } from "effect";
import type { Identity } from "~/lib/nap-server";
import { canViewSite, viewersAmong } from "~/lib/site-data";
import { LiveBinding } from "~/server/bindings";
import { Database } from "~/server/database";
import { fail } from "~/server/http";
import { inBackground } from "~/server/platform";

const MAX_SOCKETS = 1000;

type LiveEnv = {
  DB: D1Database;
};

/**
 * expiresAt: for artifact frames, when the frame token expires.
 * hostSession: on a nap's own host, so the socket ends when the person has no live host session.
 * Missing on sockets opened before this field existed, which keep working until they reconnect.
 */
type Attachment = { email: string; expiresAt?: string; hostSession?: boolean };

/**
 * Live collection updates for one site, named by its slug. D1 stays the only store: the Worker
 * writes there, then hands the change to this object, which sends it to every open page.
 * The object keeps nothing but hibernating WebSockets.
 */
export class SiteLive extends DurableObject<LiveEnv> {
  constructor(ctx: DurableObjectState, env: LiveEnv) {
    super(ctx, env);
    // Keep-alive pings get answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /** The Worker checked access and set x-nap-email. Nothing else reaches this object. */
  async fetch(request: Request) {
    const email = request.headers.get("x-nap-email");
    if (!email) return new Response("Forbidden", { status: 403 });
    const expiresAt = request.headers.get("x-nap-expires-at") ?? undefined;
    const hostSession = request.headers.get("x-nap-host-session") === "1" || undefined;
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) {
      return new Response("Too many connections", { status: 429 });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ email, expiresAt, hostSession } satisfies Attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * Sends a change to every page. Access can change while a page is open, so each send checks
   * who may still see the site and closes the sockets of everyone else.
   */
  async broadcast(slug: string, message: string) {
    const sockets = this.ctx.getWebSockets();
    if (sockets.length === 0) return;
    const attachment = (socket: WebSocket) =>
      (socket.deserializeAttachment() as Attachment | null) ?? { email: "" };
    const attachments = sockets.map(attachment);
    const emails = [...new Set(attachments.map((a) => a.email))];
    const hostEmails = [...new Set(attachments.filter((a) => a.hostSession).map((a) => a.email))];
    const db = Database.make(this.env.DB);
    const allowed = await Effect.runPromise(
      viewersAmong(slug, emails).pipe(Effect.provideService(Database, db)),
    );
    const hosted = hostEmails.length
      ? await Effect.runPromise(
          hostSessionEmails(slug, hostEmails).pipe(Effect.provideService(Database, db)),
        )
      : new Set<string>();
    const now = new Date().toISOString();
    for (const socket of sockets) {
      const { email, expiresAt, hostSession } = attachment(socket);
      try {
        if (expiresAt && expiresAt <= now) socket.close(4401, "Frame token expired");
        else if (!allowed.has(email.toLowerCase())) socket.close(4403, "Access changed");
        else if (hostSession && !hosted.has(email.toLowerCase())) {
          socket.close(4401, "Host session expired");
        } else socket.send(message);
      } catch {
        // Already closing.
      }
    }
  }

  async webSocketMessage() {
    // Pages only listen. Pings are answered by the auto-response.
  }

  async webSocketClose(socket: WebSocket, code: number) {
    try {
      socket.close(code === 1005 || code === 1006 ? 1000 : code, "Closed");
    } catch {
      // Already closed.
    }
  }
}

/**
 * GET /_nap/live with a WebSocket upgrade. For artifact frames, `identity` comes from the frame
 * token: Access does not protect that path, so its headers say nothing. `hostSession` marks a
 * socket on a nap's own host, whose host session must stay live for it to keep receiving.
 */
export const handleLiveRequest = Effect.fn("handleLiveRequest")(function* (
  slug: string,
  request: Request,
  identity: Identity,
  expiresAt?: string,
  hostSession?: boolean,
) {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return yield* fail(426, "Expected a WebSocket upgrade");
  }
  const live = yield* LiveBinding;
  if (!live) return yield* fail(503, "Live updates are unavailable");
  if (!(yield* canViewSite(slug, identity.email))) return yield* fail(404, "Nap not found");
  const headers = new Headers({ upgrade: "websocket", "x-nap-email": identity.email });
  if (expiresAt) headers.set("x-nap-expires-at", expiresAt);
  if (hostSession) headers.set("x-nap-host-session", "1");
  return yield* Effect.promise(() => live.getByName(slug).fetch("https://live/", { headers }));
});

/**
 * Which of these people hold an unexpired session on the nap's own host, lowercased. Renewal
 * mints a new session row and cookie rather than extending the old row, so a socket is tied to a
 * person with any live session for this nap, not to the row that opened it.
 */
export const hostSessionEmails = Effect.fn("hostSessionEmails")(function* (
  slug: string,
  emails: string[],
) {
  if (emails.length === 0) return new Set<string>();
  const db = yield* Database;
  const results = yield* db.all<{ email: string }>(
    `SELECT DISTINCT lower(host_sessions.email) AS email
       FROM json_each(?2) AS people
       JOIN host_sessions
         ON host_sessions.site_slug = ?1
        AND lower(host_sessions.email) = lower(people.value)
      WHERE host_sessions.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    slug,
    JSON.stringify(emails),
  );
  return new Set(results.map((row) => row.email));
});

/** Hands a committed change to the site's live object. Pages poll if this ever fails. */
export const publishChange = Effect.fnUntraced(function* (
  slug: string,
  collection: string,
  change: unknown,
) {
  const live = yield* LiveBinding;
  if (!live) return;
  const message = JSON.stringify({ type: "change", collection, change });
  yield* inBackground(
    Effect.tryPromise(() => live.getByName(slug).broadcast(slug, message)),
    "Live broadcast failed",
  ).pipe(Effect.annotateLogs({ slug }));
});
