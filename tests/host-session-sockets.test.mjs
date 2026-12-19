import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:workers") {
      return {
        url: "data:text/javascript,export const env = {}; export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }",
        shortCircuit: true,
      };
    }
    if (specifier.endsWith("channel-server-host.js?raw")) {
      return { url: "data:text/javascript,export default ''", shortCircuit: true };
    }
    if (specifier === "~/nap.config") {
      return next(new URL("../nap.config.ts", import.meta.url).href, context);
    }
    if (specifier.startsWith("~/")) {
      return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    }
    return next(specifier, context);
  },
});

const { napConfig } = await import("../nap.config.ts");
napConfig.sleep = {};
const { SiteLive, handleLiveRequest, hostSessionEmails } = await import("../src/lib/site-live.ts");
const { SiteChannel, handleChannelRequest } = await import("../src/lib/site-channel.ts");
const { respond, runNap } = await import("../src/server/runtime.ts");

const SLUG = "game";
const ACTIVE = "active@example.com";
const RENEWED = "renewed@example.com";
const OFFBOARDED = "offboarded@example.com";
const LEGACY = "legacy@example.com";
const FRAME = "frame@example.com";
const MESSAGE = JSON.stringify({ type: "change", collection: "scores", change: {} });

globalThis.WebSocketRequestResponsePair = class {};

function database({ visibility = "everyone" } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of readdirSync("migrations").sort()) {
    sqlite.exec(readFileSync(`migrations/${file}`, "utf8"));
  }
  sqlite.exec(`INSERT INTO profiles (email) VALUES
      ('${ACTIVE}'), ('${RENEWED}'), ('${OFFBOARDED}'), ('${LEGACY}'), ('${FRAME}');
    INSERT INTO sites (slug, kind, title, created_by_email, updated_by_email, current_version,
      sort_order, visibility)
      VALUES ('${SLUG}', 'site', 'Game', '${ACTIVE}', '${ACTIVE}', 'v1', 1, '${visibility}');`);
  let tokens = 0;
  const session = (email, { slug = SLUG, expires = "+1 hour", token = `t${++tokens}` } = {}) => {
    sqlite.exec(
      `INSERT INTO host_sessions (token_hash, site_slug, email, expires_at)
       VALUES ('${token}', '${slug}', '${email}',
         strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '${expires}'))`,
    );
  };
  // Active: one live session. Renewed: the old row ran out, a newer row from renewal is live.
  session(ACTIVE);
  session(RENEWED, { expires: "-1 minute" });
  session(RENEWED, { expires: "+11 hours" });
  // Offboarded: only an expired row. A session for another nap does not count.
  session(OFFBOARDED, { expires: "-1 minute" });
  session(OFFBOARDED, { slug: "other" });
  const db = {
    prepare(sql) {
      let args = [];
      return {
        bind(...values) {
          args = values;
          return this;
        },
        async first() {
          return sqlite.prepare(sql).get(...args) ?? null;
        },
        async all() {
          return { results: sqlite.prepare(sql).all(...args) };
        },
        async run() {
          const result = sqlite.prepare(sql).run(...args);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      };
    },
  };
  return {
    sqlite,
    env: {
      DB: db,
      SITES: {
        async get() {
          return null;
        },
      },
    },
  };
}

class FakeSocket {
  constructor(attachment) {
    this.attachment = attachment;
    this.sent = [];
    this.closed = [];
  }
  deserializeAttachment() {
    return this.attachment;
  }
  serializeAttachment(attachment) {
    this.attachment = attachment;
  }
  send(data) {
    this.sent.push(data);
  }
  close(code, reason) {
    this.closed.push({ code, reason });
  }
}

function fakeCtx(sockets) {
  return {
    getWebSockets: () => sockets,
    setWebSocketAutoResponse() {},
  };
}

test("hostSessionEmails: any unexpired session for this nap and person, lowercased", async () => {
  const { env } = database();
  const found = await runNap(
    env,
    hostSessionEmails(SLUG, [ACTIVE.toUpperCase(), RENEWED.toUpperCase(), OFFBOARDED]),
  );
  assert.deepEqual([...found].sort(), [ACTIVE, RENEWED]);
});

test("live: own-host sockets end when the host session is gone, not when renewal paid a new row", async () => {
  const { env } = database();
  const active = new FakeSocket({ email: ACTIVE, hostSession: true });
  const renewed = new FakeSocket({ email: RENEWED, hostSession: true });
  const offboarded = new FakeSocket({ email: OFFBOARDED, hostSession: true });
  const legacy = new FakeSocket({ email: LEGACY });
  const frame = new FakeSocket({ email: FRAME, expiresAt: "2999-01-01T00:00:00.000Z" });
  const expired = new FakeSocket({ email: FRAME, expiresAt: "2000-01-01T00:00:00.000Z" });
  const sockets = [active, renewed, offboarded, legacy, frame, expired];
  const live = new SiteLive(fakeCtx(sockets), env);

  await live.broadcast(SLUG, MESSAGE);

  assert.deepEqual(offboarded.closed, [{ code: 4401, reason: "Host session expired" }]);
  assert.deepEqual(offboarded.sent, []);
  assert.deepEqual(expired.closed, [{ code: 4401, reason: "Frame token expired" }]);
  for (const socket of [active, renewed, legacy, frame]) {
    assert.deepEqual(socket.closed, []);
    assert.deepEqual(socket.sent, [MESSAGE]);
  }
});

test("live: a host socket whose person can no longer view the nap is closed as access changed", async () => {
  const { env, sqlite } = database();
  sqlite.exec(`UPDATE sites SET visibility = 'selected' WHERE slug = '${SLUG}'`);
  const socket = new FakeSocket({ email: RENEWED, hostSession: true });
  const live = new SiteLive(fakeCtx([socket]), env);
  await live.broadcast(SLUG, MESSAGE);
  assert.deepEqual(socket.closed, [{ code: 4403, reason: "Access changed" }]);
  assert.deepEqual(socket.sent, []);
});

function peer(overrides = {}) {
  return {
    id: "p1",
    email: ACTIVE,
    name: "Active",
    shape: "",
    color: "",
    slug: SLUG,
    joinedAt: 1,
    state: null,
    ...overrides,
  };
}

test("channel: checkAccess closes lost host sessions and expired frames, keeps renewed and legacy sockets", async () => {
  const { env } = database();
  const active = new FakeSocket(peer({ id: "active", email: ACTIVE, hostSession: true }));
  const renewed = new FakeSocket(peer({ id: "renewed", email: RENEWED, hostSession: true }));
  const offboarded = new FakeSocket(peer({ id: "off", email: OFFBOARDED, hostSession: true }));
  const legacy = new FakeSocket(peer({ id: "legacy", email: LEGACY }));
  const frame = new FakeSocket(
    peer({ id: "frame", email: FRAME, expiresAt: "2999-01-01T00:00:00.000Z" }),
  );
  const expired = new FakeSocket(
    peer({ id: "expired", email: FRAME, expiresAt: "2000-01-01T00:00:00.000Z" }),
  );
  const sockets = [active, renewed, offboarded, legacy, frame, expired];
  const channel = new SiteChannel(fakeCtx(sockets), env);

  // A message from the offboarded socket runs the recheck; its own message is not handled.
  await channel.webSocketMessage(
    offboarded,
    JSON.stringify({ t: "presence", state: { shouldNotLand: true } }),
  );
  assert.deepEqual(offboarded.closed, [{ code: 4401, reason: "Host session expired" }]);
  assert.deepEqual(offboarded.attachment.state, null);
  assert.deepEqual(expired.closed, [{ code: 4401, reason: "Frame token expired" }]);
  for (const socket of [active, renewed, legacy, frame]) assert.deepEqual(socket.closed, []);

  // The allowed sockets still work after the recheck.
  await channel.webSocketMessage(active, JSON.stringify({ t: "presence", state: { ready: true } }));
  assert.deepEqual(active.attachment.state, { ready: true });
  assert.ok(
    legacy.sent.some((text) => text.includes('"presence"') && text.includes('"ready":true')),
  );
});

test("upgrade handlers mark only own-host sockets with x-nap-host-session", async () => {
  const { env } = database();
  const calls = [];
  const namespace = {
    getByName(name) {
      return {
        async fetch(url, init) {
          calls.push({ name, url: String(url), headers: new Headers(init?.headers) });
          return new Response(null, { status: 200 });
        },
        async broadcast() {},
      };
    },
  };
  const liveEnv = { ...env, LIVE: namespace };
  const channelEnv = { ...env, CHANNELS: namespace };
  const identity = { email: ACTIVE, name: "Active" };
  const upgrade = (path) =>
    new Request(`https://${SLUG}.nap.test${path}`, { headers: { upgrade: "websocket" } });

  await respond(liveEnv, handleLiveRequest(SLUG, upgrade("/_nap/live"), identity, undefined, true));
  assert.equal(calls.at(-1).headers.get("x-nap-host-session"), "1");
  assert.equal(calls.at(-1).headers.get("x-nap-email"), ACTIVE);

  await respond(
    liveEnv,
    handleLiveRequest(SLUG, upgrade("/_nap/live"), identity, "2999-01-01T00:00:00.000Z"),
  );
  assert.equal(calls.at(-1).headers.get("x-nap-host-session"), null);
  assert.equal(calls.at(-1).headers.get("x-nap-expires-at"), "2999-01-01T00:00:00.000Z");

  await respond(
    channelEnv,
    handleChannelRequest(SLUG, "lobby", upgrade("/_nap/channel/lobby"), identity, undefined, true),
  );
  assert.equal(calls.at(-1).headers.get("x-nap-host-session"), "1");

  await respond(
    channelEnv,
    handleChannelRequest(
      SLUG,
      "lobby",
      upgrade("/_nap/channel/lobby?watch=1"),
      identity,
      "2999-01-01T00:00:00.000Z",
    ),
  );
  assert.equal(calls.at(-1).headers.get("x-nap-host-session"), null);
  assert.equal(calls.at(-1).headers.get("x-nap-expires-at"), "2999-01-01T00:00:00.000Z");
  assert.equal(calls.at(-1).headers.get("x-nap-watch"), "1");
});

test("sleep: channel messages count, and open sockets stop delivering after expiry", async () => {
  const { sqlite, env } = database();
  const yesterday = new Date(Date.now() - 86400000).toISOString();
  sqlite.prepare("UPDATE sites SET last_active_at=?").run(yesterday);
  const sender = new FakeSocket(peer());
  const ctx = fakeCtx([sender]);
  await new SiteChannel(ctx, env).webSocketMessage(
    sender,
    JSON.stringify({ t: "presence", state: 1 }),
  );
  assert.ok(sqlite.prepare("SELECT last_active_at FROM sites").get().last_active_at > yesterday);
  sqlite.exec("UPDATE sites SET last_active_at='2024-01-02T00:00:00.000Z'");
  await new SiteChannel(ctx, env).webSocketMessage(
    sender,
    JSON.stringify({ t: "presence", state: 2 }),
  );
  assert.equal(sender.attachment.state, 1);
  assert.equal(sender.closed[0].code, 4403);
  const listener = new FakeSocket({ email: ACTIVE });
  await new SiteLive(fakeCtx([listener]), env).broadcast(SLUG, MESSAGE);
  assert.equal(listener.closed[0].code, 4403);
  assert.deepEqual(listener.sent, []);
});
