import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:workers") {
      return {
        url: "data:text/javascript,export const env = {}; export class DurableObject {}",
        shortCircuit: true,
      };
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
const { resolveHost, isContentDomainHost } = await import("../src/lib/site-serving.ts");
const { napHostOrigin, napLabel, napUrl } = await import("../src/lib/nap-urls.ts");
const { redirectFromOldHost } = await import("../src/lib/content-domain.ts");
const { gateContentHost, handleHostEnter, mintHostEntry, HOST_SESSION_COOKIE, HOST_WORKER_COOKIE } =
  await import("../src/lib/host-sessions.ts");
const { respond, runNap } = await import("../src/server/runtime.ts");
const { settingsFromEnv } = await import("../src/server/platform.ts");
const { fillDeploymentText } = await import("../src/lib/deployment-text.ts");
const { renderInstructions } = await import("../src/lib/instructions-text.ts");
const topic = (name) =>
  readFileSync(new URL(`../src/content/instructions/${name}.md`, import.meta.url), "utf8");
const { contentAccess, productionSettings } = await import("../infra/production.ts");
const { napConfig } = await import("../nap.config.ts");

const ROOT = "nap.test";
const CONTENT = "napcontent.test";

test("hosts without a separate content domain: as before", () => {
  assert.deepEqual(resolveHost(ROOT, ROOT), { type: "dashboard" });
  assert.deepEqual(resolveHost(`elo.${ROOT}`, ROOT), { type: "site", slug: "elo" });
  assert.deepEqual(resolveHost(`ELO.${ROOT}:443`, ROOT, ROOT), { type: "site", slug: "elo" });
  assert.deepEqual(resolveHost(`artifacts.${ROOT}`, ROOT), { type: "artifacts" });
  assert.deepEqual(resolveHost(`a.b.${ROOT}`, ROOT), { type: "unknown" });
  assert.deepEqual(resolveHost("localhost:1337", ROOT), { type: "dashboard" });
  assert.equal(isContentDomainHost(`elo.${ROOT}`, ROOT, ROOT), false);
});

test("hosts with a separate content domain", () => {
  const host = (name) => resolveHost(name, ROOT, CONTENT);
  assert.deepEqual(host(ROOT), { type: "dashboard" });
  assert.deepEqual(host(`elo.${CONTENT}`), { type: "site", slug: "elo" });
  assert.deepEqual(host(`elo.${ROOT}`), { type: "moved", slug: "elo" });
  assert.deepEqual(host(CONTENT), { type: "contentApex" });
  assert.deepEqual(host(`www.${CONTENT}`), { type: "contentApex" });
  assert.deepEqual(host(`a.b.${CONTENT}`), { type: "unknown" });
  assert.deepEqual(host(`artifacts.${ROOT}`), { type: "artifacts" });
  assert.deepEqual(host("localhost"), { type: "dashboard" });
  // A look-alike is neither.
  assert.deepEqual(host(`elo.x${CONTENT}`), { type: "dashboard" });
  for (const name of [CONTENT, `www.${CONTENT}`, `elo.${CONTENT}`, `a.b.${CONTENT}:443`]) {
    assert.equal(isContentDomainHost(name, ROOT, CONTENT), true, name);
  }
  for (const name of [ROOT, `elo.${ROOT}`, `x${CONTENT}`, "localhost"]) {
    assert.equal(isContentDomainHost(name, ROOT, CONTENT), false, name);
  }
});

test("every nap is at <root>/<name>; naps on their own host are framed from their host", () => {
  const site = { slug: "elo", kind: "site" };
  const framed = { slug: "abc", kind: "artifact" };
  const place = { rootDomain: ROOT, contentDomain: CONTENT };
  assert.equal(napUrl(site, place), `https://${ROOT}/elo`);
  assert.equal(napUrl(framed, place), `https://${ROOT}/abc`);
  assert.equal(napUrl(site, { rootDomain: ROOT }), `https://${ROOT}/elo`);
  assert.equal(
    napUrl(site, { ...place, localOrigin: "http://localhost:1" }),
    "http://localhost:1/s/elo/",
  );
  assert.equal(napHostOrigin("elo", place), `https://elo.${CONTENT}`);
  assert.equal(napHostOrigin("elo", { rootDomain: ROOT }), `https://elo.${ROOT}`);
  assert.equal(napLabel(site, place), `${ROOT}/elo`);
  assert.equal(napLabel(framed, place), `${ROOT}/abc`);
  assert.equal(napLabel(site), `${napConfig.rootDomain}/elo`);
});

test("settings: the content domain", () => {
  assert.equal(settingsFromEnv({ NAP_ROOT_DOMAIN: ROOT }, "x.test").contentDomain, ROOT);
  const separate = settingsFromEnv({ NAP_ROOT_DOMAIN: ROOT, NAP_CONTENT_DOMAIN: CONTENT }, "x");
  assert.equal(separate.contentDomain, CONTENT);
});

test("agent texts: every nap at <root>/<name>, its host on the content domain", () => {
  const config = { ...napConfig, rootDomain: ROOT, contentDomain: CONTENT };
  assert.equal(
    fillDeploymentText("<n>.{{contentDomain}} {{rootDomain}}", config),
    `<n>.${CONTENT} ${ROOT}`,
  );
  assert.equal(
    fillDeploymentText("{{contentDomain}}", { ...config, contentDomain: undefined }),
    ROOT,
  );
  for (const name of ["index", "sites", "api"]) {
    const text = renderInstructions(topic(name), config, ROOT);
    assert.ok(text.includes(`${ROOT}/<name>`) || text.includes(`${ROOT}/<id>`), name);
    assert.ok(!text.includes(`<name>.${ROOT}`) && !text.includes(`<id>.${ROOT}`), name);
    assert.doesNotMatch(text, /\{\{contentDomain\}\}/);
  }
  const sites = renderInstructions(topic("sites"), config, ROOT);
  assert.ok(sites.includes(`https://<name>.${CONTENT}`), "names the host, for location.origin");
});

// Production settings for an instance with a separate content domain.
const production = () => ({
  accountId: "a".repeat(32),
  zoneId: "z".repeat(32),
  zoneName: "nap.test",
  accessIssuer: "https://team.cloudflareaccess.com",
  databaseId: "",
  dns: [ROOT, `*.${ROOT}`].map((name) => ({
    name,
    type: "AAAA",
    content: "100::",
    proxied: true,
    ttl: 1,
  })),
  people: ["you@example.com"],
  humanAccess: {
    type: "self_hosted",
    name: "nap",
    domain: `${ROOT}/*`,
    destinations: [
      { type: "public", uri: `${ROOT}/*` },
      { type: "public", uri: `*.${ROOT}/*` },
    ],
    sessionDuration: "168h",
    appLauncherVisible: true,
    allowedIdps: ["idp"],
    autoRedirectToIdentity: false,
  },
  content: {
    zoneId: "c".repeat(32),
    zoneName: CONTENT,
    dns: [CONTENT, `*.${CONTENT}`].map((name) => ({
      name,
      type: "AAAA",
      content: "100::",
      proxied: true,
      ttl: 1,
    })),
  },
});

test("production settings describe a separate content domain's zone", () => {
  const check = (config, content = CONTENT) => productionSettings(config, ROOT, content);
  const config = production();
  assert.equal(check(config), config);
  const invalid = /Invalid production settings/;
  assert.throws(() => check({ ...production(), content: undefined }), invalid, "needs its zone");
  assert.throws(() => check(production(), ROOT), invalid, "no content zone without the setting");
  const unproxied = production();
  unproxied.content.dns[1].proxied = false;
  assert.throws(() => check(unproxied), invalid, "proxied records");
  const noApex = production();
  noApex.content.dns = noApex.content.dns.slice(1);
  assert.throws(() => check(noApex), invalid, "the apex too");
  assert.throws(
    () => check({ ...production(), content: { ...production().content, zoneName: "other.test" } }),
    invalid,
  );
  // Not inside the root's zone: that would share the root's cookies again.
  const inRootZone = production();
  inRootZone.content = { ...inRootZone.content, zoneName: "nap.test" };
  inRootZone.content.dns = ["u.nap.test", "*.u.nap.test"].map((name) => ({
    ...production().content.dns[0],
    name,
  }));
  assert.throws(() => check(inRootZone, "u.nap.test"), invalid);
  // The human application must not cover the content domain itself.
  const covered = production();
  covered.humanAccess.destinations.push({ type: "public", uri: `*.${CONTENT}/*` });
  assert.throws(() => check(covered), invalid);
});

test("Access lets the naps' hosts through: the Worker checks its own sessions there", () => {
  assert.deepEqual(contentAccess(production(), CONTENT, ROOT), {
    type: "self_hosted",
    name: "nap-content",
    domain: `${CONTENT}/*`,
    destinations: [
      { type: "public", uri: `${CONTENT}/*` },
      { type: "public", uri: `*.${CONTENT}/*` },
    ],
    appLauncherVisible: false,
  });
  // Without a separate content domain the naps' hosts are *.<root>, which humanAccess leaves out.
  assert.deepEqual(contentAccess({ ...production(), content: undefined }, ROOT, ROOT), {
    type: "self_hosted",
    name: "nap-content",
    domain: `*.${ROOT}/*`,
    destinations: [{ type: "public", uri: `*.${ROOT}/*` }],
    appLauncherVisible: false,
  });
  const same = { ...production(), content: undefined };
  same.humanAccess.destinations = [{ type: "public", uri: `${ROOT}/*` }];
  assert.equal(productionSettings(same, ROOT, ROOT), same);
  same.humanAccess.destinations.push({ type: "public", uri: `*.${ROOT}/*` });
  assert.throws(() => productionSettings(same, ROOT, ROOT), /Invalid production settings/);
});

function database() {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of readdirSync("migrations").sort()) {
    sqlite.exec(readFileSync(`migrations/${file}`, "utf8"));
  }
  sqlite.exec(`INSERT INTO profiles (email, display_name) VALUES ('o@x.test', 'Owner')`);
  const site = (slug, kind) =>
    sqlite.exec(`INSERT INTO sites (slug, title, created_by_email, updated_by_email, current_version,
      sort_order, kind) VALUES ('${slug}', '${slug}', 'o@x.test', 'o@x.test', 'v1', 1, '${kind}')`);
  site("elo", "site");
  site("board", "artifact");
  sqlite.exec(
    `INSERT INTO nap_redirects (slug, site_slug) VALUES ('old-elo', 'elo'), ('old-board', 'board')`,
  );
  return {
    exec(text) {
      sqlite.exec(text);
    },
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
    async batch(statements) {
      return Promise.all(statements.map((statement) => statement.run()));
    },
  };
}

test("old <name>.<root> hosts only redirect, to <root>/<name>", async () => {
  const env = { DB: database(), NAP_ROOT_DOMAIN: ROOT, NAP_CONTENT_DOMAIN: CONTENT };
  const place = { rootDomain: ROOT, contentDomain: CONTENT };
  const old = (slug, path, method = "GET") =>
    respond(
      env,
      redirectFromOldHost(slug, new Request(`https://${slug}.${ROOT}${path}`, { method }), place),
    );
  const own = await old("elo", "/games/a?x=1");
  assert.equal(own.status, 302);
  assert.equal(own.headers.get("location"), `https://${ROOT}/elo/games/a?x=1`);
  const posted = await old("elo", "/_nap/data/scores", "POST");
  assert.equal(posted.status, 307, "method-preserving");
  const framed = await old("board", "/notes/?x=1");
  assert.equal(framed.status, 302);
  assert.equal(framed.headers.get("location"), `https://${ROOT}/board/notes/?x=1`);
  assert.equal((await old("board", "/")).headers.get("location"), `https://${ROOT}/board`);
  const renamed = await old("old-elo", "/a?b");
  assert.equal(renamed.headers.get("location"), `https://${ROOT}/elo/a?b`);
  assert.equal((await old("old-board", "/")).headers.get("location"), `https://${ROOT}/board`);
  const worker = await respond(
    env,
    redirectFromOldHost(
      "elo",
      new Request(`https://elo.${ROOT}/sw.js`, { headers: { "service-worker": "script" } }),
      place,
    ),
  );
  assert.equal(worker.status, 404, "an old service worker gets no update");
  assert.equal(worker.headers.get("clear-site-data"), '"storage"');
  const missing = await old("nobody", "/");
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("location"), null);
});

const ROOT_ORIGIN = `https://${ROOT}`;
const HOST = `https://elo.${CONTENT}`;

/** A one-time entry token for elo, as the page at <root>/elo makes one. */
const entryFor = (env, slug = "elo", email = "o@x.test") => runNap(env, mintHostEntry(slug, email));

/** POST <host>/_nap/enter as the page at <root>/<name> does it, with fetch. */
const enter = (env, token, { origin = ROOT_ORIGIN, host = HOST, slug = "elo" } = {}) =>
  respond(
    env,
    handleHostEnter(
      slug,
      new Request(`${host}/_nap/enter`, {
        method: "POST",
        headers: {
          origin,
          "content-type": "application/json",
          "sec-fetch-mode": "cors",
          "sec-fetch-site": "cross-site",
        },
        body: JSON.stringify({ token }),
      }),
      ROOT_ORIGIN,
    ),
  );

const sessionCookie = (response) =>
  /__Host-nap-session=([^;]+)/.exec(response.headers.get("set-cookie") ?? "")?.[1];

test("/_nap/enter: only Nap's page opens a session, once per entry token", async () => {
  const env = { DB: database(), NAP_ROOT_DOMAIN: ROOT, NAP_CONTENT_DOMAIN: CONTENT };
  const preflight = await respond(
    env,
    handleHostEnter(
      "elo",
      new Request(`${HOST}/_nap/enter`, { method: "OPTIONS", headers: { origin: ROOT_ORIGIN } }),
      ROOT_ORIGIN,
    ),
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), ROOT_ORIGIN);
  assert.equal(preflight.headers.get("access-control-allow-credentials"), "true");

  const token = await entryFor(env);
  // Another nap's page, a nap in Nap's frame ("null"), or no Origin at all: refused, and the
  // token is not spent.
  for (const origin of [`https://board.${CONTENT}`, "null", `https://evil.test`]) {
    assert.equal((await enter(env, token, { origin })).status, 403, origin);
  }
  const opened = await enter(env, token);
  assert.equal(opened.status, 204);
  assert.equal(opened.headers.get("access-control-allow-origin"), ROOT_ORIGIN);
  const [partitioned, worker] = opened.headers.getSetCookie();
  assert.match(partitioned, /^__Host-nap-session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=43200/);
  for (const flag of ["Secure", "HttpOnly", "SameSite=None", "Partitioned"]) {
    assert.ok(partitioned.split("; ").includes(flag), flag);
  }
  // The same session for Chrome's service workers, which send no partitioned cookies.
  assert.match(worker, /^__Host-nap-worker=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=43200/);
  assert.equal(worker.split("=")[1].split(";")[0], partitioned.split("=")[1].split(";")[0]);
  assert.ok(!worker.includes("Partitioned"));
  for (const flag of ["Secure", "HttpOnly", "SameSite=None"]) {
    assert.ok(worker.split("; ").includes(flag), flag);
  }
  assert.equal((await enter(env, token)).status, 403, "spent");
  assert.equal((await enter(env, "x".repeat(43))).status, 403, "unknown");
  assert.equal((await enter(env, "short")).status, 400);

  // An entry token is for one nap: not another nap's host.
  const forElo = await entryFor(env);
  assert.equal(
    (await enter(env, forElo, { slug: "other", host: `https://other.${CONTENT}` })).status,
    403,
  );
  // Naps in Nap's frame have no host session.
  const forBoard = await entryFor(env, "board");
  assert.equal((await enter(env, forBoard, { slug: "board" })).status, 403);
  // Expired.
  const late = await entryFor(env);
  env.DB.exec("UPDATE host_entries SET expires_at = '2000-01-01T00:00:00.000Z'");
  assert.equal((await enter(env, late)).status, 403);
  // Someone who may not view the nap.
  env.DB.exec("UPDATE sites SET visibility = 'private' WHERE slug = 'elo'");
  const stranger = await entryFor(env, "elo", "stranger@x.test");
  assert.equal((await enter(env, stranger)).status, 403);
});

test("/_nap/enter by a form POST opens the nap in the tab, on its own paths only", async () => {
  const env = { DB: database(), NAP_ROOT_DOMAIN: ROOT, NAP_CONTENT_DOMAIN: CONTENT };
  const post = async (to) =>
    respond(
      env,
      handleHostEnter(
        "elo",
        new Request(`${HOST}/_nap/enter`, {
          method: "POST",
          headers: {
            origin: ROOT_ORIGIN,
            "content-type": "application/x-www-form-urlencoded",
            "sec-fetch-mode": "navigate",
            "sec-fetch-dest": "document",
            "sec-fetch-site": "cross-site",
          },
          body: new URLSearchParams({ token: await entryFor(env), to }),
        }),
        ROOT_ORIGIN,
      ),
    );
  const opened = await post("/games/a?x=1");
  assert.equal(opened.status, 303);
  assert.equal(opened.headers.get("location"), "/games/a?x=1");
  assert.ok(sessionCookie(opened));
  for (const to of ["//evil.test/", "https://evil.test/", "/\\evil.test", "games"]) {
    assert.equal((await post(to)).headers.get("location"), "/", to);
  }
});

test("content hosts: only the nap's own pages, and only with a session", async () => {
  const env = { DB: database(), NAP_ROOT_DOMAIN: ROOT, NAP_CONTENT_DOMAIN: CONTENT };
  const opened = await enter(env, await entryFor(env));
  const session = sessionCookie(opened);
  const cookie = `other=1; ${HOST_SESSION_COOKIE}=${session}`;
  /** Runs the gate: the email it lets through, or the response it ends with. */
  const gate = async (path, headers = {}, init = {}) => {
    const request = new Request(`${HOST}${path}`, { ...init, headers });
    return runNap(env, gateContentHost(request, "elo", ROOT_ORIGIN)).then(
      (passed) => ({
        email: passed.headers.get("cf-access-authenticated-user-email"),
        dev: passed.headers.get("x-nap-dev-email"),
      }),
      async () => {
        const response = await respond(env, gateContentHost(request, "elo", ROOT_ORIGIN));
        return { status: response.status, response };
      },
    );
  };
  const same = { cookie, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" };

  // The nap's own pages, with the session: the person is the session's, whatever else says so.
  assert.deepEqual(await gate("/_nap/me", same), { email: "o@x.test", dev: null });
  assert.deepEqual(
    await gate("/_nap/me", {
      ...same,
      "cf-access-authenticated-user-email": "boss@x.test",
      "x-nap-dev-email": "boss@x.test",
    }),
    { email: "o@x.test", dev: null },
  );
  const post = await gate(
    "/_nap/data/scores",
    { ...same, origin: HOST, "content-type": "application/json" },
    { method: "POST", body: "{}" },
  );
  assert.equal(post.email, "o@x.test");
  // The frame at <root>/elo loads the nap: a navigation from another site.
  const framed = await gate("/games/", {
    cookie,
    "sec-fetch-site": "cross-site",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "iframe",
  });
  assert.equal(framed.email, "o@x.test");
  // Its socket, from its own origin.
  const socket = { cookie, upgrade: "websocket", origin: HOST };
  assert.equal((await gate("/_nap/live", socket)).email, "o@x.test");

  // Other pages in the same partition carry the cookie too: other naps (same site), naps in
  // Nap's frame (opaque origins on the root), and anything else. They get nothing.
  for (const site of ["same-site", "cross-site", "none"]) {
    assert.equal(
      (await gate("/_nap/data/scores", { ...same, "sec-fetch-site": site })).status,
      403,
      site,
    );
  }
  assert.equal(
    (await gate("/_nap/me", { ...same, origin: `https://board.${CONTENT}` })).status,
    403,
  );
  assert.equal((await gate("/_nap/me", { ...same, origin: "null" })).status, 403);
  assert.equal(
    (await gate("/_nap/live", { ...socket, origin: `https://board.${CONTENT}` })).status,
    403,
    "another nap's socket",
  );
  assert.equal((await gate("/_nap/live", { cookie, upgrade: "websocket" })).status, 403);
  const formFromElsewhere = await gate(
    "/_nap/files",
    {
      cookie,
      "sec-fetch-site": "same-site",
      "sec-fetch-mode": "navigate",
      "sec-fetch-dest": "document",
    },
    { method: "POST", body: "x" },
  );
  assert.equal(formFromElsewhere.status, 403, "a form from another nap");
  // Nap's routes are no pages: another nap may not open them in a frame or a tab either.
  for (const dest of ["iframe", "document"]) {
    const opened = await gate("/_nap/fetch?url=https%3A%2F%2Fapi.example.com%2F", {
      cookie,
      "sec-fetch-site": "same-site",
      "sec-fetch-mode": "navigate",
      "sec-fetch-dest": dest,
    });
    assert.equal(opened.status, 403, dest);
  }
  // Old browsers without Fetch Metadata: reads pass; writes need the Origin header.
  assert.equal((await gate("/app.js", { cookie })).email, "o@x.test");
  assert.equal(
    (await gate("/_nap/data/x", { cookie }, { method: "POST", body: "{}" })).status,
    403,
  );

  // A session is for its nap's host only, and only while it lasts.
  const elsewhere = await runNap(
    env,
    gateContentHost(
      new Request(`https://board.${CONTENT}/`, { headers: same }),
      "board",
      ROOT_ORIGIN,
    ),
  ).then(
    () => "passed",
    () => "refused",
  );
  assert.equal(elsewhere, "refused");

  // The unpartitioned copy, for service workers: their requests and the frames they load, but
  // never a tab, which goes to <root>/<name>.
  const worker = `${HOST_WORKER_COOKIE}=${session}`;
  assert.equal((await gate("/app.js", { ...same, cookie: worker })).email, "o@x.test");
  const throughWorker = await gate("/", {
    cookie: worker,
    "sec-fetch-site": "same-origin",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "empty",
  });
  assert.equal(throughWorker.email, "o@x.test");
  const tabWithWorker = await gate("/", {
    cookie: worker,
    "sec-fetch-site": "none",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
  });
  assert.equal(tabWithWorker.status, 302);
  const tabWithSession = await gate("/", {
    cookie,
    "sec-fetch-site": "none",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
  });
  assert.equal(tabWithSession.email, "o@x.test", "a nap opened in the tab");

  // No session. A tab: to the nap's page on the root, which frames it.
  const tab = await gate("/games/a?x=1", {
    "sec-fetch-site": "none",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
  });
  assert.equal(tab.status, 302);
  assert.equal(tab.response.headers.get("location"), `${ROOT_ORIGIN}/elo/games/a?x=1`);
  assert.equal(
    (await gate("/", { accept: "text/html" })).response.headers.get("location"),
    `${ROOT_ORIGIN}/elo`,
  );
  // The frame: tell Nap's page, which opens a session.
  const frame = await gate("/", {
    "sec-fetch-site": "cross-site",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "iframe",
  });
  assert.equal(frame.status, 401);
  assert.match(await frame.response.text(), /nap:host:signin/);
  assert.match(
    frame.response.headers.get("content-security-policy"),
    /frame-ancestors 'self' https:\/\/nap\.test/,
  );
  // Anything else.
  assert.equal((await gate("/_nap/me", { "sec-fetch-site": "same-origin" })).status, 401);
  assert.equal(
    (await gate("/_nap/me", { ...same, cookie: `${HOST_SESSION_COOKIE}=${"x".repeat(43)}` }))
      .status,
    401,
  );
  env.DB.exec("UPDATE host_sessions SET expires_at = '2000-01-01T00:00:00.000Z'");
  // (This isolate remembers valid sessions for up to a minute.)
  const fresh = await enter(env, await entryFor(env));
  assert.ok(sessionCookie(fresh));
});
