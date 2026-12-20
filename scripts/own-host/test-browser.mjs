// Checks naps on their own host in a real browser against Nap on a new local Alchemy stage: Nap's
// page at <root>/<name> frames the nap's host, opens a session there with a partitioned cookie,
// and the nap gets an origin of its own (storage, its data, sockets), with the address bar and
// title following it. Other naps in the same browser cannot use its session, a tab that opens the
// host goes to <root>/<name>, and a browser that keeps no cookies in frames gets the nap in the
// tab. Needs Google Chrome, or CHROME_PATH, and openssl.
//
// Chrome resolves the test's domains to a local HTTPS proxy in front of the stage, which has a
// certificate made for the run.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer as createHttpsServer } from "node:https";
import { request as httpRequest } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { startLocalNap } from "../lib/local-nap.mjs";

const PORT = 8799;
const TLS_PORT = 8800;
const ROOT = "nap.test";
const CONTENT = "napcontent.test";
const OWNER = "elias@example.test";
const CHROME =
  process.env.CHROME_PATH ??
  [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].find((path) => existsSync(path));

function send(path, { method = "GET", headers = {}, body, host = ROOT } = {}) {
  return new Promise((resolve, reject) => {
    const length = body ? { "content-length": Buffer.byteLength(body) } : {};
    const req = httpRequest(
      { host: "127.0.0.1", port: PORT, path, method, headers: { host, ...length, ...headers } },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: data }));
      },
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}
const json = (path, value, headers = {}) =>
  send(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(value),
  });

async function signIn() {
  const start = JSON.parse((await json("/_nap/api/auth/device", { client: "own host test" })).text);
  const dev = { "x-nap-dev-email": OWNER };
  const approved = await json(`/api/connect/${start.user_code}`, { action: "approve" }, dev);
  assert.equal(approved.status, 200, approved.text);
  const token = await json("/_nap/api/auth/token", { device_code: start.device_code });
  // People without a name go to the welcome page first.
  await send("/api/me", { headers: dev });
  const named = await send("/api/me", {
    method: "PATCH",
    headers: { "content-type": "application/json", ...dev },
    body: JSON.stringify({ displayName: "Elias" }),
  });
  assert.equal(named.status, 200, named.text);
  return JSON.parse(token.text).token;
}

async function publish(token, query, body) {
  const created = await send(`/_nap/api/naps?${query}`, {
    method: "POST",
    headers: { "content-type": "text/html", authorization: `Bearer ${token}` },
    body,
  });
  assert.equal(created.status, 201, created.text);
  return JSON.parse(created.text);
}

/** A certificate for the test's names, and the hash Chrome is told to trust. */
function certificate(dir) {
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  execFileSync("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    key,
    "-out",
    cert,
    "-days",
    "1",
    "-subj",
    "/CN=nap own host test",
    "-addext",
    `subjectAltName=DNS:${ROOT},DNS:*.${CONTENT}`,
  ]);
  const der = execFileSync("openssl", ["x509", "-in", cert, "-pubkey", "-noout"]);
  const spki = execFileSync("openssl", ["pkey", "-pubin", "-outform", "der"], { input: der });
  const hash = execFileSync("openssl", ["dgst", "-sha256", "-binary"], { input: spki });
  return { key: readFileSync(key), cert: readFileSync(cert), spki: hash.toString("base64") };
}

/** HTTPS in front of the stage, keeping the Host header, WebSockets included. */
function startProxy({ key, cert }) {
  const server = createHttpsServer({ key, cert }, (request, response) => {
    const upstream = httpRequest(
      {
        host: "127.0.0.1",
        port: PORT,
        path: request.url,
        method: request.method,
        headers: request.headers,
      },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.rawHeaders);
        answer.pipe(response);
      },
    );
    upstream.on("error", () => response.destroy());
    request.pipe(upstream);
  });
  server.on("upgrade", (request, socket, head) => {
    const upstream = connect(PORT, "127.0.0.1", () => {
      const lines = [`${request.method} ${request.url} HTTP/1.1`];
      for (let index = 0; index < request.rawHeaders.length; index += 2) {
        lines.push(`${request.rawHeaders[index]}: ${request.rawHeaders[index + 1]}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  return new Promise((resolve) => server.listen(TLS_PORT, "127.0.0.1", () => resolve(server)));
}

// The nap on its own host: what it gets there, as window.results.
const HOSTED = `<!doctype html>
<html><head><title>Hosted</title><link rel="icon" href="/icon.svg">
<script src="/_nap/client.js"></script></head>
<body><h1>hosted</h1>
<script>
window.results = (async () => {
  const r = { origin: location.origin, path: location.pathname + location.search + location.hash };
  r.me = (await nap.me()).email;
  const n = Number(localStorage.getItem("n") || 0) + 1;
  localStorage.setItem("n", String(n));
  r.localStorage = n;
  r.indexedDB = await new Promise((resolve, reject) => {
    const open = indexedDB.open("test", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kv");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("kv", "readwrite");
      const store = tx.objectStore("kv");
      const read = store.get("n");
      read.onsuccess = () => {
        const next = (read.result || 0) + 1;
        store.put(next, "n");
        tx.oncomplete = () => resolve(next);
      };
    };
  });
  const scores = nap.db.collection("scores");
  await scores.create({ points: n });
  r.documents = (await scores.list()).documents.length;
  const channel = nap.channel("lobby");
  for (let i = 0; i < 50 && channel.status !== "open"; i++) await new Promise((ok) => setTimeout(ok, 100));
  r.channel = channel.status;
  r.pointerLock = typeof document.body.requestPointerLock;
  r.worker = await navigator.serviceWorker.register("/sw.js").then(() => "registered", (e) => String(e));
  return r;
})();
</script></body></html>`;

// Another nap on its own host, which tries to use the first one's session.
const OTHER = `<!doctype html><title>Other</title><body><script>
window.results = (async () => {
  const r = {};
  r.fetch = await fetch("https://hosted.${CONTENT}/_nap/me", { credentials: "include" })
    .then((x) => x.status, (e) => "blocked");
  r.post = await fetch("https://hosted.${CONTENT}/_nap/data/scores", {
    method: "POST", credentials: "include", mode: "no-cors",
    headers: { "content-type": "text/plain" }, body: JSON.stringify({ points: 99 }),
  }).then(() => "sent", () => "blocked");
  r.socket = await new Promise((resolve) => {
    const socket = new WebSocket("wss://hosted.${CONTENT}/_nap/channel/lobby");
    socket.onopen = () => { resolve("open"); socket.close(); };
    socket.onerror = () => resolve("refused");
  });
  return r;
})();
</script></body>`;

const dir = await mkdtemp(join(tmpdir(), "nap-own-host-"));
let nap;
let proxy;
let browser;
try {
  assert.ok(CHROME, "Google Chrome not found: set CHROME_PATH");
  const tls = certificate(dir);
  proxy = await startProxy(tls);
  nap = await startLocalNap({
    port: PORT,
    label: "ownhost",
    vars: {
      // The network rule, with no hosts beyond what each nap lists.
      VITE_NAP_TEST_NETWORK: "{}",
      VITE_NAP_TEST_WAKE: "viewers",
      NAP_ROOT_DOMAIN: ROOT,
      NAP_CONTENT_DOMAIN: CONTENT,
    },
  });
  const token = await signIn();
  const hosted = await publish(token, "name=hosted&ownHost=true&access=everyone", HOSTED);
  assert.equal(hosted.url, `https://${ROOT}/hosted`, "its URL is on the root");
  await publish(token, "name=other&ownHost=true&access=everyone", OTHER);
  // Allow this origin so the session checks below still have to stop the other nap.
  const otherUpload = await send("/_nap/api/naps/other/versions", {
    method: "POST",
    headers: {
      "content-type": "multipart/form-data; boundary=x",
      authorization: `Bearer ${token}`,
    },
    body: `--x\r\nContent-Disposition: form-data; name="files"; filename="index.html"\r\n\r\n${OTHER}\r\n--x\r\nContent-Disposition: form-data; name="files"; filename="nap.json"\r\n\r\n{"network":["hosted.${CONTENT}"]}\r\n--x--\r\n`,
  });
  assert.equal(otherUpload.status, 200, otherUpload.text);
  // Its icon and its service worker, as files of the nap.
  const files = await send(`/_nap/api/naps/hosted/versions`, {
    method: "POST",
    headers: {
      "content-type": "multipart/form-data; boundary=x",
      authorization: `Bearer ${token}`,
    },
    body: [
      ["index.html", "text/html", HOSTED],
      ["icon.svg", "image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"/>'],
      ["sw.js", "text/javascript", "self.addEventListener('fetch', () => {});"],
    ]
      .map(
        ([name, type, content]) =>
          `--x\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n${content}\r\n`,
      )
      .join("")
      .concat("--x--\r\n"),
  });
  assert.ok(files.status < 300, files.text);

  const launch = (args = []) =>
    chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: [
        `--host-resolver-rules=MAP ${ROOT} 127.0.0.1:${TLS_PORT}, MAP *.${CONTENT} 127.0.0.1:${TLS_PORT}`,
        `--ignore-certificate-errors-spki-list=${tls.spki}`,
        ...args,
      ],
    });
  browser = await launch();
  const context = await browser.newContext();
  const page = await context.newPage();
  if (process.env.NAP_TEST_DEBUG) {
    page.on("response", (r) =>
      console.log("RESP", r.status(), r.request().method(), r.request().resourceType(), r.url()),
    );
    page.on("console", (m) => console.log("CONSOLE", m.text()));
    page.on("requestfailed", (r) => console.log("FAILED", r.url(), r.failure()?.errorText));
  }
  const frameOf = (name) =>
    page.frames().find((frame) => frame.url().startsWith(`https://${name}.${CONTENT}/`));
  const resultsIn = async (name) => {
    let frame;
    for (let i = 0; i < 100 && !(frame = frameOf(name)); i++) await page.waitForTimeout(100);
    assert.ok(frame, `the frame of ${name}`);
    await frame.waitForFunction(() => window.results, null, { timeout: 15_000 });
    return frame.evaluate(() => window.results);
  };

  // The nap at <root>/<name>, framed from its host, with a path, query, and hash.
  await nap.sql("UPDATE sites SET last_active_at='2024-01-02T00:00:00.000Z' WHERE slug='hosted'");
  await page.goto(`https://${ROOT}/hosted/?x=1#top`);
  assert.equal(frameOf("hosted"), undefined);
  await page.getByRole("button", { name: "Wake it up" }).click({ timeout: 5000 });
  const first = await resultsIn("hosted");
  if (process.env.NAP_TEST_DEBUG) console.log(first, frameOf("hosted").url(), page.url());
  assert.equal(first.origin, `https://hosted.${CONTENT}`, "its own origin");
  assert.equal(first.path, "/?x=1#top");
  assert.equal(first.me, OWNER, "the person, from the session");
  assert.equal(first.localStorage, 1);
  assert.equal(first.indexedDB, 1);
  assert.equal(first.documents, 1, "its data");
  assert.equal(first.channel, "open", "a channel socket");
  assert.equal(first.pointerLock, "function");
  // The network rule: its own origin (service worker included) works, other hosts do not.
  const outside = (frame) =>
    frame.evaluate(async () => {
      const blocked = [];
      addEventListener("securitypolicyviolation", (event) => blocked.push(event.violatedDirective));
      const own = await fetch("/sw.js");
      const other = await fetch("https://evil.example.org/x").then(
        () => "reached",
        () => "failed",
      );
      // The violation is reported in a task of its own.
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { csp: own.headers.get("content-security-policy"), other, blocked };
    });
  const hostedOut = await outside(frameOf("hosted"));
  assert.match(hostedOut.csp, /; default-src 'none'; script-src 'self' 'unsafe-inline'/);
  assert.match(hostedOut.csp, /connect-src 'self' wss:\/\/hosted\.[^ ]+ blob: data:/);
  assert.deepEqual([hostedOut.other, hostedOut.blocked], ["failed", ["connect-src"]]);
  assert.equal(first.worker, "registered", "service workers");
  assert.equal(await page.title(), "Hosted");
  await page.waitForFunction(() =>
    document.querySelector('link[rel="icon"][href^="data:image/svg"]'),
  );

  // Storage lasts across reloads.
  await page.reload();
  const second = await resultsIn("hosted");
  assert.equal(second.localStorage, 2);
  assert.equal(second.indexedDB, 2);

  // The address bar follows the nap.
  await frameOf("hosted").evaluate(() => history.pushState(null, "", "/games/mini?y=2"));
  await page.waitForURL(`https://${ROOT}/hosted/games/mini?y=2`);

  // Another nap in the same browser cannot use its session.
  await page.goto(`https://${ROOT}/other`);
  const other = await resultsIn("other");
  assert.equal(other.fetch, "blocked", "no CORS for other origins");
  assert.equal(other.socket, "refused");
  const scores = await send("/_nap/api/naps/hosted/data/scores", {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(JSON.parse(scores.text).documents.length, 2, "nothing written from the other nap");

  // A tab that opens the host goes to the nap's page on the root.
  await page.goto(`https://hosted.${CONTENT}/games/a?b=1`);
  await page.waitForURL(`https://${ROOT}/hosted/games/a?b=1`);
  await page.waitForSelector(`iframe[src^="https://hosted.${CONTENT}/games/a?b=1"]`);

  // A browser that keeps no cookies in frames from other sites: the nap opens in the tab.
  const plain = await browser.newContext();
  const tab = await plain.newPage();
  // (Here the page's fetch to /_nap/enter fails, so the frame never gets a session.)
  await tab.route(`https://hosted.${CONTENT}/_nap/enter`, (route) =>
    route.request().resourceType() === "fetch" ? route.abort() : route.continue(),
  );
  await tab.goto(`https://${ROOT}/hosted/?z=3`);
  await tab.waitForURL(`https://hosted.${CONTENT}/?z=3`, { timeout: 20_000 });
  await tab.waitForFunction(() => window.results, null, { timeout: 15_000 });
  const inTab = await tab.evaluate(() => window.results);
  assert.equal(inTab.me, OWNER);
  await plain.close();

  // nap.json's crossOriginIsolated: Nap's page and the frame are cross-origin isolated, for
  // SharedArrayBuffer (threads in WebAssembly). Other naps are not.
  assert.equal(await frameOf("hosted").evaluate(() => crossOriginIsolated), false);
  const isolated = await publish(token, "name=isolated&ownHost=true&access=everyone", "<p>x</p>");
  assert.equal(isolated.url, `https://${ROOT}/isolated`);
  const isolatedFiles = await send(`/_nap/api/naps/isolated/versions`, {
    method: "POST",
    headers: {
      "content-type": "multipart/form-data; boundary=x",
      authorization: `Bearer ${token}`,
    },
    body: [
      [
        "index.html",
        "text/html",
        "<!doctype html><title>Isolated</title><script>window.isolation = { isolated: crossOriginIsolated, shared: typeof SharedArrayBuffer }</script>",
      ],
      ["nap.json", "application/json", JSON.stringify({ crossOriginIsolated: true })],
    ]
      .map(
        ([name, type, content]) =>
          `--x\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n${content}\r\n`,
      )
      .join("")
      .concat("--x--\r\n"),
  });
  assert.equal(isolatedFiles.status, 200, isolatedFiles.text);
  await page.goto(`https://${ROOT}/isolated`);
  await page.waitForFunction(() => crossOriginIsolated, null, { timeout: 15_000 });
  let isolatedFrame;
  for (let i = 0; i < 100 && !isolatedFrame; i++) {
    isolatedFrame = page
      .frames()
      .find((frame) => frame.url().startsWith(`https://isolated.${CONTENT}/`));
    if (!isolatedFrame) await page.waitForTimeout(100);
  }
  assert.ok(isolatedFrame, "the isolated nap's frame");
  await isolatedFrame.waitForFunction(() => window.isolation, null, { timeout: 15_000 });
  assert.deepEqual(await isolatedFrame.evaluate(() => window.isolation), {
    isolated: true,
    shared: "function",
  });
  const isolatedOut = await outside(isolatedFrame);
  assert.deepEqual([isolatedOut.other, isolatedOut.blocked], ["failed", ["connect-src"]]);

  // Chrome with third-party cookies blocked: the partitioned session still works. (Service
  // workers do not: Chrome sends their requests without partitioned cookies.)
  await browser.close();
  browser = await launch(["--test-third-party-cookie-phaseout"]);
  const blocked = await browser.newPage();
  await blocked.goto(`https://${ROOT}/hosted/`);
  let blockedFrame;
  for (let i = 0; i < 100; i++) {
    blockedFrame = blocked
      .frames()
      .find((frame) => frame.url().startsWith(`https://hosted.${CONTENT}/`));
    if (blockedFrame) break;
    await blocked.waitForTimeout(100);
  }
  assert.ok(blockedFrame, "framed, not in the tab");
  await blockedFrame.waitForFunction(() => window.results, null, { timeout: 15_000 });
  const withoutThirdParty = await blockedFrame.evaluate(() => window.results);
  assert.equal(withoutThirdParty.me, OWNER);
  assert.equal(withoutThirdParty.documents, 4);
  assert.equal(new URL(blocked.url()).host, ROOT);

  console.log("Own host browser tests passed.");
} finally {
  await browser?.close();
  proxy?.close();
  await nap?.stop();
  await rm(dir, { recursive: true, force: true });
}
