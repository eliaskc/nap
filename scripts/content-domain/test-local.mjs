// Checks a Nap with a separate content domain against a new local Alchemy stage: naps on their
// own host at <root>/<name>, framed from <name>.<content> with a session that only that page
// opens, old <name>.<root> hosts that only redirect, naps in the frame unaffected, and content
// hosts that serve nothing but their one nap, to its own pages. Never touches production.
// (pnpm test:own-host checks the same in a browser.)
import { request as httpRequest } from "node:http";
import assert from "node:assert/strict";
import { napConfig } from "../../nap.config.ts";
import { startLocalNap } from "../lib/local-nap.mjs";

const PORT = 8795;
const ROOT = napConfig.rootDomain;
const CONTENT = "napcontent.test";
const OWNER = "owner@example.com";
const OTHER = "other@example.com";

/** node:http, because fetch() does not let us set the Host header. */
function send(path, { method = "GET", host = "localhost", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const length = body ? { "content-length": Buffer.byteLength(body) } : {};
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: PORT,
        path,
        method,
        headers: { host, ...length, ...headers },
        agent: false,
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          let json = null;
          try {
            json = JSON.parse(data);
          } catch {
            /* not JSON */
          }
          resolve({ status: res.statusCode, headers: res.headers, text: data, json });
        });
      },
    );
    req.setTimeout(10_000, () => req.destroy(new Error(`Timeout: ${method} ${host}${path}`)));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

/** The local dev proxy sometimes drops a request; the Worker never saw it, so send it again. */
async function call(path, options = {}) {
  for (let attempt = 0; ; attempt++) {
    const res = await send(path, options);
    if (attempt < 3 && res.status === 503 && res.text.includes("restarted mid-request")) continue;
    return res;
  }
}

/** A WebSocket handshake through the Host header. Resolves with the status it got. */
function upgrade(path, { host, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: "127.0.0.1",
      port: PORT,
      path,
      headers: {
        host,
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": Buffer.from("nap-content-test!").toString("base64"),
        ...headers,
      },
      agent: false,
    });
    req.setTimeout(10_000, () => req.destroy(new Error(`Timeout: upgrade ${host}${path}`)));
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
}

const as = (email) => ({ "x-nap-dev-email": email });
const bearer = (token) => ({ authorization: `Bearer ${token}` });
const postJson = (path, value, headers = {}) =>
  call(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(value),
  });

async function signIn(email) {
  const start = await postJson("/_nap/api/auth/device", { client: `Test agent for ${email}` });
  assert.equal(start.status, 200, start.text);
  const approved = await postJson(
    `/api/connect/${start.json.user_code}`,
    { action: "approve" },
    as(email),
  );
  assert.equal(approved.status, 200, approved.text);
  const exchanged = await postJson("/_nap/api/auth/token", { device_code: start.json.device_code });
  assert.equal(exchanged.status, 200, exchanged.text);
  return exchanged.json.token;
}

/** What Access adds on the root. The Worker reads the header there. */
const rootSession = (email) => ({ "cf-access-authenticated-user-email": email, ...as(email) });
const ROOT_ORIGIN = `https://${ROOT}`;

let nap;
try {
  nap = await startLocalNap({
    port: PORT,
    label: "content",
    vars: { VITE_NAP_TEST_WAKE: "viewers", NAP_CONTENT_DOMAIN: CONTENT },
  });
  const ownerToken = await signIn(OWNER);
  await signIn(OTHER);
  // Names, so the welcome page does not stand in front of page visits.
  for (const email of [OWNER, OTHER]) {
    await nap.sql(
      "UPDATE profiles SET display_name = ? WHERE email = ?",
      email.split("@")[0],
      email,
    );
  }

  // Publishing: every nap's URL is on the root, also on its own host.
  const page = `<!doctype html><title>Hosted</title><script src="/_nap/client.js"></script><h1>hosted</h1>`;
  const hosted = await call("/_nap/api/naps?name=hosted&ownHost=true&access=everyone", {
    method: "POST",
    host: ROOT,
    headers: { "content-type": "text/html", ...bearer(ownerToken) },
    body: page,
  });
  assert.equal(hosted.status, 201, hosted.text);
  assert.equal(hosted.json.url, `https://${ROOT}/hosted`);
  assert.equal(hosted.json.ownHost, true);
  const framed = await call("/_nap/api/naps?name=framed&access=everyone", {
    method: "POST",
    host: ROOT,
    headers: { "content-type": "multipart/form-data; boundary=nap-test", ...bearer(ownerToken) },
    body:
      [
        ["index.html", "<title>Framed</title><h1>framed</h1>"],
        ["nap.json", JSON.stringify({ data: { allow: { hosted: ["shared"] } } })],
      ]
        .map(
          ([name, value]) =>
            `--nap-test\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\n\r\n${value}\r\n`,
        )
        .join("") + "--nap-test--\r\n",
  });
  assert.equal(framed.status, 201, framed.text);
  assert.equal(framed.json.url, `https://${ROOT}/framed`);
  const listed = await call("/_nap/api/naps", { host: ROOT, headers: bearer(ownerToken) });
  assert.equal(listed.json.naps.find((n) => n.id === "hosted").url, `https://${ROOT}/hosted`);
  // The instructions name the host, for what location.origin is there.
  const instructions = await call("/_nap/api/instructions/sites", { host: ROOT });
  assert.ok(instructions.text.includes(`https://<name>.${CONTENT}`), "instructions");

  const hostedHost = `hosted.${CONTENT}`;
  const hostedOrigin = `https://${hostedHost}`;

  /** Nap's page at <root>/hosted, as `email`: it frames the host, with an entry token. */
  const viewer = async (email, path = "/hosted") => {
    const res = await call(path, {
      host: ROOT,
      headers: { ...rootSession(email), "sec-fetch-dest": "document" },
    });
    assert.equal(res.status, 200, res.text);
    return {
      text: res.text,
      src: res.text.match(/data-src="([^"]+)"/)?.[1],
      origin: res.text.match(/data-host-origin="([^"]+)"/)?.[1],
      entry: res.text.match(/data-entry="([^"]+)"/)?.[1],
      csp: res.headers["content-security-policy"],
    };
  };
  /** What the page does with its entry token: a session cookie for the host. */
  const enter = async (entry, { host = hostedHost, origin = ROOT_ORIGIN } = {}) =>
    call("/_nap/enter", {
      method: "POST",
      host,
      headers: {
        origin,
        "content-type": "application/x-www-form-urlencoded",
        "sec-fetch-site": "cross-site",
        "sec-fetch-mode": "cors",
      },
      body: new URLSearchParams({ token: entry }).toString(),
    });
  const sessionFor = async (email) => {
    const opened = await enter((await viewer(email)).entry);
    assert.equal(opened.status, 204, opened.text);
    return []
      .concat(opened.headers["set-cookie"])
      .map((cookie) => cookie.split(";")[0])
      .join("; ");
  };

  // The page at <root>/hosted frames its host, with the path and query.
  const shown = await viewer(OTHER, "/hosted/notes?x=1");
  assert.equal(shown.src, `${hostedOrigin}/notes?x=1`);
  assert.equal(shown.origin, hostedOrigin);
  assert.match(shown.entry, /^[A-Za-z0-9_-]{43}$/);
  assert.match(shown.csp, new RegExp(`frame-src 'self' ${hostedOrigin}`));
  assert.match(shown.csp, new RegExp(`connect-src 'self' ${hostedOrigin}`));
  assert.match(shown.text, /allow-same-origin/);
  // Only Nap's page may spend an entry token: not another nap's page, nor one in Nap's frame.
  assert.equal((await enter(shown.entry, { origin: `https://framed.${CONTENT}` })).status, 403);
  assert.equal((await enter(shown.entry, { origin: "null" })).status, 403);
  // A token for another nap's host does nothing there.
  assert.equal((await enter(shown.entry, { host: `framed.${CONTENT}` })).status, 403);
  // A new one while the page is open.
  const renewed = await call("/hosted/_nap/host", {
    method: "POST",
    host: ROOT,
    headers: { ...rootSession(OTHER), "sec-fetch-site": "same-origin" },
  });
  assert.equal(renewed.status, 200, renewed.text);
  assert.match(renewed.json.token, /^[A-Za-z0-9_-]{43}$/);
  const crossRenew = await call("/hosted/_nap/host", {
    method: "POST",
    host: ROOT,
    headers: { ...rootSession(OTHER), "sec-fetch-site": "same-site" },
  });
  assert.equal(crossRenew.status, 403, "not from other sites");

  const cookie = await sessionFor(OTHER);
  assert.match(cookie, /__Host-nap-session=/);
  const content = async (path, { host = hostedHost, headers = {}, ...options } = {}) =>
    call(path, {
      host,
      ...options,
      headers: { cookie, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", ...headers },
    });
  const frameLoad = {
    "sec-fetch-site": "cross-site",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "iframe",
  };

  // The nap on its host: its page (in the frame, telling Nap's page where it is), window.nap,
  // its data, and a channel socket.
  const home = await content("/", { headers: frameLoad });
  assert.equal(home.status, 200, home.text);
  assert.match(home.text, /<h1>hosted<\/h1>/);
  assert.match(home.text, /nap:location/, "the frame script");
  assert.equal(
    home.headers["content-security-policy"],
    `frame-ancestors 'self' ${ROOT_ORIGIN}`,
    "only Nap's page frames it",
  );
  assert.equal((await content("/_nap/client.js")).status, 200);
  const me = await content("/_nap/me");
  assert.equal(me.status, 200, me.text);
  assert.equal(me.json.email, OTHER, "the person from the session");
  assert.equal((await content("/_nap/people")).status, 200);
  const written = await content("/_nap/data/scores", {
    method: "POST",
    headers: { "content-type": "application/json", origin: hostedOrigin },
    body: JSON.stringify({ points: 3 }),
  });
  assert.equal(written.status, 201, written.text);
  const scores = await content("/_nap/data/scores");
  assert.equal(scores.status, 200, scores.text);
  assert.equal(scores.json.documents.length, 1);
  assert.equal(scores.json.documents[0].createdBy, OTHER);
  assert.equal(
    await upgrade("/_nap/channel/lobby", {
      host: hostedHost,
      headers: { cookie, origin: hostedOrigin },
    }),
    101,
    "a channel socket",
  );
  assert.equal(
    await upgrade("/_nap/channel/lobby", {
      host: hostedHost,
      headers: { cookie, origin: `https://framed.${CONTENT}` },
    }),
    403,
    "not from another nap's page",
  );
  assert.equal(
    await upgrade("/_nap/channel/lobby", { host: hostedHost, headers: { origin: hostedOrigin } }),
    401,
    "no socket without a session",
  );
  const favicon = await content("/favicon.ico");
  assert.equal(favicon.status, 200, "Nap's favicon for naps without one");

  // Identity: only the session. Access's headers and the local dev header count for nothing here.
  for (const headers of [rootSession(OTHER), as(OTHER)]) {
    const res = await call("/_nap/me", {
      host: hostedHost,
      headers: { ...headers, "sec-fetch-site": "same-origin" },
    });
    assert.equal(res.status, 401);
  }
  const spoofed = await content("/_nap/me", {
    headers: { "cf-access-authenticated-user-email": OWNER, "x-nap-dev-email": OWNER },
  });
  assert.equal(spoofed.json.email, OTHER);
  // Other pages with the cookie (other naps, naps in Nap's frame) get nothing.
  for (const site of ["same-site", "cross-site"]) {
    assert.equal((await content("/_nap/me", { headers: { "sec-fetch-site": site } })).status, 403);
  }

  // Strict host dispatch: nothing but this nap on its host.
  for (const path of [
    "/api/me",
    "/api/sites",
    "/connect",
    "/welcome",
    "/claim/x",
    "/framed",
    "/s/framed/",
    "/_nap/api/naps",
    "/_nap/api/instructions",
    "/_nap/api/publish.mjs",
    "/_nap/drafts",
    `/_nap/frame/${"x".repeat(43)}/`,
    "/_nap/hooks/slack",
    "/_nap/unknown",
  ]) {
    const res = await content(path);
    assert.equal(
      res.status,
      404,
      `${path} on a content host: ${res.status} ${res.text.slice(0, 80)}`,
    );
  }
  const slack = await content("/_nap/hooks/slack", {
    method: "POST",
    headers: { origin: hostedOrigin },
    body: "x",
  });
  assert.equal(slack.status, 404);
  const otherData = await content("/_nap/data/@framed/scores");
  assert.equal(otherData.status, 403, "another nap's data only when its nap.json allows it");

  // Tabs that open a host go to the nap's page on the root.
  const tab = {
    "sec-fetch-site": "none",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
  };
  for (const [host, path, location] of [
    [hostedHost, "/notes?x=1", `${ROOT_ORIGIN}/hosted/notes?x=1`],
    [`framed.${CONTENT}`, "/notes?x=1", `${ROOT_ORIGIN}/framed/notes?x=1`],
    [`nobody.${CONTENT}`, "/", `${ROOT_ORIGIN}/nobody`],
  ]) {
    const res = await call(path, { host, headers: tab });
    assert.equal(res.status, 302, host);
    assert.equal(res.headers.location, location);
  }
  // Without a session, nothing else.
  assert.equal((await call("/", { host: `nobody.${CONTENT}` })).status, 401);
  assert.equal((await call("/", { host: `a.b.${CONTENT}` })).status, 404);
  // The apex and www: to the dashboard.
  for (const host of [CONTENT, `www.${CONTENT}`]) {
    const apex = await call("/anything", { host });
    assert.equal(apex.status, 302, host);
    assert.equal(apex.headers.location, `https://${ROOT}/`);
  }

  // The old host only redirects, to the root, and serves nothing.
  const oldHost = `hosted.${ROOT}`;
  const old = await call("/games/a?x=1", { host: oldHost, headers: rootSession(OTHER) });
  assert.equal(old.status, 302);
  assert.equal(old.headers.location, `${ROOT_ORIGIN}/hosted/games/a?x=1`);
  const oldPost = await call("/_nap/data/scores", {
    method: "POST",
    host: oldHost,
    headers: { ...rootSession(OTHER), "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(oldPost.status, 307);
  for (const path of ["/", "/_nap/client.js", "/_nap/me", "/_nap/data/scores", "/_nap/access"]) {
    const res = await call(path, { host: oldHost, headers: rootSession(OTHER) });
    assert.equal(res.status, 302, `${path} on the old host`);
  }
  assert.equal(
    await upgrade("/_nap/channel/lobby", { host: oldHost, headers: rootSession(OTHER) }),
    302,
    "no sockets on the old host",
  );
  const oldFramed = await call("/notes/?x=1", {
    host: `framed.${ROOT}`,
    headers: rootSession(OTHER),
  });
  assert.equal(oldFramed.status, 302);
  assert.equal(oldFramed.headers.location, `${ROOT_ORIGIN}/framed/notes/?x=1`);
  assert.equal(
    (await call("/", { host: `nobody.${ROOT}`, headers: rootSession(OTHER) })).status,
    404,
  );
  // Its files never run on the root, also not through the local /s/ stand-in.
  assert.equal((await call("/s/hosted/", { host: ROOT, headers: rootSession(OTHER) })).status, 404);

  // A nap in the frame works as before.
  const framedViewer = await call("/framed", {
    host: ROOT,
    headers: { ...rootSession(OTHER), "sec-fetch-dest": "document" },
  });
  assert.equal(framedViewer.status, 200, framedViewer.text);
  const frameSrc = framedViewer.text.match(/data-src="([^"]+)"/)?.[1];
  assert.ok(frameSrc?.startsWith("/_nap/frame/"), "the viewer frames the nap");
  assert.doesNotMatch(framedViewer.text, /data-host-origin/);
  const frame = await call(`${frameSrc}`, { host: ROOT });
  assert.equal(frame.status, 200);
  assert.match(frame.text, /framed/);

  // Age both kinds while the browser still has working credentials.
  const idle = "2024-01-02T00:00:00.000Z";
  const setTime = (slug, time) =>
    nap.sql("UPDATE sites SET last_active_at=? WHERE slug=?", time, slug);
  const stamp = async (slug) =>
    (await nap.sql("SELECT last_active_at, woken_at, woken_by_email FROM sites WHERE slug=?", slug))
      .results[0];
  const socket = (path) =>
    upgrade(path, { host: hostedHost, headers: { cookie, origin: hostedOrigin } });
  const active = async (slug, request) => {
    const earlier = new Date(Date.now() - 4 * 3600000).toISOString();
    await setTime(slug, earlier);
    await request();
    const now = (await stamp(slug)).last_active_at;
    assert.ok(now > earlier, String(request));
    await request();
    assert.equal((await stamp(slug)).last_active_at, now, "throttled");
  };
  await active("framed", () => viewer(OTHER, "/framed"));
  await active("framed", () => call(frameSrc, { host: ROOT }));
  await active("hosted", () => content("/", { headers: frameLoad }));
  await active("hosted", () =>
    content("/_nap/files", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "hello",
    }),
  );
  for (const path of ["data/scores", "rtc", "fetch?url=https://example.org"])
    await active("hosted", () => content(`/_nap/${path}`));
  for (const path of ["live", "channel/lobby"])
    await active("hosted", () => socket(`/_nap/${path}`));
  await active("framed", async () =>
    assert.equal((await content("/_nap/data/@framed/shared")).status, 200),
  );
  await setTime("framed", idle);
  assert.match((await viewer(OTHER, "/framed")).text, /Wake it up/);
  for (const path of [
    "",
    `_nap/version/${framed.json.version}/index.html`,
    "_nap/data/scores",
    "_nap/files",
    "_nap/rtc",
    "_nap/fetch",
    "_nap/ext/echo",
    "_nap/me",
  ]) {
    assert.equal((await call(frameSrc + path, { host: ROOT })).status, 404, path);
  }
  for (const path of ["live", "channel/lobby"])
    assert.equal(await upgrade(frameSrc + "_nap/" + path, { host: ROOT }), 404, path);
  assert.equal((await content("/_nap/data/@framed/shared")).status, 404);
  const wake = (site) =>
    call("/framed/_nap/wake", {
      host: ROOT,
      method: "POST",
      headers: { ...rootSession(OTHER), "sec-fetch-site": site },
    });
  assert.equal(
    (await call("/framed/_nap/wake", { host: ROOT, headers: rootSession(OTHER) })).status,
    405,
  );
  assert.equal((await wake("same-site")).status, 403);
  assert.equal((await wake("cross-site")).status, 403);
  assert.equal((await stamp("framed")).last_active_at, idle);
  assert.equal((await wake("same-origin")).status, 204);
  const woke = await stamp("framed");
  assert.equal(woke.woken_by_email, OTHER);
  assert.equal(woke.woken_at, woke.last_active_at);
  const entry = (await viewer(OTHER)).entry;
  await setTime("hosted", idle);
  assert.equal((await enter(entry)).status, 403);
  assert.match((await viewer(OTHER)).text, /Wake it up/);
  assert.equal((await content("/", { headers: frameLoad })).status, 302);
  for (const path of [
    "data/scores",
    "files",
    "rtc",
    "notify",
    "me",
    "people",
    "data/@framed/shared",
  ])
    assert.equal((await content("/_nap/" + path)).status, 404, path);
  assert.equal((await content("/_nap/fetch?url=https://example.org")).status, 403);
  for (const path of ["live", "channel/lobby"])
    assert.equal(await socket("/_nap/" + path), 404, path);
  assert.equal((await stamp("hosted")).last_active_at, idle);

  // A rename: the old name redirects, and sessions on the old host end.
  const renamed = await call("/api/sites/hosted", {
    method: "PATCH",
    host: ROOT,
    headers: { ...rootSession(OWNER), "content-type": "application/json" },
    body: JSON.stringify({ title: "Hosted", slug: "hosted-two" }),
  });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal((await stamp("hosted-two")).last_active_at, idle, "renaming does not wake it");
  const left = await nap.sql("SELECT count(*) AS n FROM host_sessions WHERE site_slug = 'hosted'");
  assert.equal(left.results[0].n, 0, "the old host's sessions ended");
  const oldName = await call("/hosted/x?y=1", { host: ROOT, headers: rootSession(OTHER) });
  assert.equal(oldName.status, 302);
  assert.equal(oldName.headers.location, "/hosted-two/x?y=1");
  const oldNameOldHost = await call("/x?y=1", { host: oldHost, headers: rootSession(OTHER) });
  assert.equal(oldNameOldHost.status, 302);
  assert.equal(oldNameOldHost.headers.location, `${ROOT_ORIGIN}/hosted-two/x?y=1`);

  console.log("Content domain tests passed.");
} finally {
  await nap?.stop();
}
