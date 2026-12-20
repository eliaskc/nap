// The network rule and sealed naps in Chrome, against the frame suite's local stage (its config:
// NETWORK below). A tiny server on another port stands in for every outside host
// (<name>.localhost resolves to it), and counts what reaches it, UDP for WebRTC included.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createSocket } from "node:dgram";
import { once } from "node:events";

/** The stage's network setting (VITE_NAP_TEST_NETWORK). */
export const NETWORK = {
  allow: ["allowed.localhost"],
  // More hosts for the sealed nap by name: a sealed nap never gets them.
  naps: { "sealed-report": ["evil.localhost"] },
  sealed: ["listed-report"],
};

const LINK = "https://reports.example.org/quarterly?year=2026";

const page = (title) => `<!doctype html><title>${title}</title>
<script src="/_nap/client.js"></script>
<style>body{font:16px system-ui;margin:8%;color-scheme:light dark}a{color:inherit}</style>
<h1>${title}</h1>
<p><a id="out" href="${LINK}" target="_blank">Read the full report</a></p>
<p id="numbers">Revenue: <span id="revenue">…</span></p>
<iframe name="sink" hidden></iframe>
<script>window.answer = eval("21 * 2")</script>`;

const SERVER = `export default class { constructor(c) { this.c = c } join(p) { this.c.send({ ok: true }, { to: p.id }) } }`;

/** Every way out a page has, to `url`. What the page itself saw: the CSP violations. */
async function probes(url) {
  const blocked = [];
  addEventListener("securitypolicyviolation", (event) => blocked.push(event.violatedDirective));
  const settle = (promise) =>
    Promise.race([
      promise.then(
        () => "ok",
        () => "error",
      ),
      new Promise((resolve) => setTimeout(() => resolve("timeout"), 3000)),
    ]);
  const loaded = (element) =>
    new Promise((resolve, reject) => {
      element.onload = resolve;
      element.onerror = reject;
      document.head.append(element);
    });
  await settle(fetch(url + "/fetch"));
  await settle(
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", url + "/xhr");
      xhr.onload = resolve;
      xhr.onerror = reject;
      xhr.send();
    }),
  );
  await settle(
    new Promise((resolve, reject) => {
      const socket = new WebSocket(url.replace("http:", "ws:") + "/ws");
      socket.onopen = resolve;
      socket.onerror = reject;
    }),
  );
  await settle(
    new Promise((resolve, reject) => {
      const events = new EventSource(url + "/events");
      events.onopen = resolve;
      events.onerror = () => {
        events.close();
        reject();
      };
    }),
  );
  await settle(
    new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = resolve;
      image.onerror = reject;
      image.src = url + "/img";
    }),
  );
  await settle(loaded(Object.assign(document.createElement("script"), { src: url + "/script" })));
  await settle(
    loaded(
      Object.assign(document.createElement("link"), { rel: "stylesheet", href: url + "/css" }),
    ),
  );
  await settle(new FontFace("Outside", `url(${url}/font)`).load());
  navigator.sendBeacon(url + "/beacon", "x");
  await settle(
    new Promise((resolve) => {
      const source = `try { importScripts("${url}/worker") } catch {} postMessage(1)`;
      const worker = new Worker(
        URL.createObjectURL(new Blob([source], { type: "text/javascript" })),
      );
      worker.onmessage = () => {
        worker.terminate();
        resolve();
      };
    }),
  );
  const form = Object.assign(document.createElement("form"), {
    action: url + "/form",
    method: "post",
    target: "sink",
  });
  document.body.append(form);
  form.submit();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  return blocked;
}
const WAYS_OUT = [
  "fetch",
  "xhr",
  "ws",
  "events",
  "img",
  "script",
  "css",
  "font",
  "beacon",
  "worker",
  "form",
];

/** Nap's own endpoints for the page, which the rule must leave working. */
async function napWorks() {
  await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
  const scores = nap.db.collection("scores");
  await scores.create({ points: 1 });
  const listed = (await scores.list()).documents.length;
  const file = await nap.files.upload(new Blob(["hello"], { type: "text/plain" }));
  const read = await (await fetch(nap.files.url(file.id))).text();
  const live = await new Promise((resolve) => {
    const stop = scores.subscribe(() => {
      stop();
      resolve("live");
    });
    setTimeout(() => resolve("no live"), 5000);
  });
  const lobby = nap.channel("lobby");
  const server = await new Promise((resolve) => {
    lobby.on("message", ({ data }) => resolve(data.ok === true ? "server" : "other"));
    setTimeout(() => resolve("no server"), 5000);
  });
  lobby.leave();
  // The local stage cannot reach the host, so only how it fails says anything: Nap refusing a
  // sealed nap (NapError 403), or anything but the Content Security Policy for others.
  const violations = [];
  const record = (event) => violations.push(event.violatedDirective);
  addEventListener("securitypolicyviolation", record);
  const fetched = await nap.fetch("https://api.example.com/x").then(
    (response) => `status ${response.status}`,
    (error) => (error.name === "NapError" ? `NapError ${error.status}` : "failed"),
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  removeEventListener("securitypolicyviolation", record);
  if (violations.length) return { blocked: violations };
  const me = (await nap.me()).email;
  return { listed, read, live, server, fetched, me, answer: window.answer };
}

export async function networkChecks({ context, token, send, port, napFrame, until, shots }) {
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(`${req.headers.host.split(":")[0]}${req.url}`);
    res.writeHead(200, {
      "access-control-allow-origin": "*",
      "content-type": req.url === "/css" ? "text/css" : "text/javascript",
    });
    res.end(req.url === "/events" ? "" : "/* outside */");
  });
  server.on("upgrade", (req, socket) => {
    hits.push(`${req.headers.host.split(":")[0]}${req.url}`);
    socket.destroy();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const stun = createSocket("udp4");
  let stunPackets = 0;
  stun.on("message", () => stunPackets++);
  stun.bind(0, "127.0.0.1");
  await once(stun, "listening");
  const outside = (host) => `http://${host}:${server.address().port}`;
  const evil = outside("evil.localhost");

  const upload = async (name, manifest, path = `/_nap/api/naps?name=${name}`) => {
    const files = {
      "index.html": page(name === "sealed-report" ? "Sealed report" : "Quarterly report"),
      "nap.json": JSON.stringify({ ...manifest, servers: { lobby: "server.js" } }),
      "server.js": SERVER,
    };
    const body =
      Object.entries(files)
        .map(
          ([file, text]) =>
            `--x\r\nContent-Disposition: form-data; name="files"; filename="${file}"\r\n\r\n${text}\r\n`,
        )
        .join("") + "--x--\r\n";
    return send(path, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "multipart/form-data; boundary=x",
      },
      body,
    });
  };
  const open = async (tab, name) => {
    await tab.goto(`http://localhost:${port}/${name}`);
    await tab.frameLocator("iframe[data-nap-content]").locator("h1").waitFor();
    return napFrame(tab);
  };
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const warnings = [];
  tab.on("console", (message) => message.type() === "warning" && warnings.push(message.text()));
  // The comments script talks to the Nap bar: it loaded, and reads the page.
  await tab.addInitScript(() =>
    addEventListener("message", (event) => {
      if (String(event.data?.type).startsWith("nap:comments:")) window.commentsSaid = true;
    }),
  );

  try {
    // A sealed nap.json with hosts, data.allow, or on its own host: refused, naming the conflict.
    for (const [manifest, query, pattern] of [
      [{ sealed: true, network: ["a.example.org"] }, "name=bad-1", /cannot have "network"/],
      [{ sealed: true, fetch: ["a.example.org"] }, "name=bad-2", /cannot have "fetch"/],
      [{ sealed: true, data: { allow: { x: ["y"] } } }, "name=bad-3", /"data.allow"/],
      [{ sealed: true }, "name=bad-4&ownHost=true", /own host cannot be sealed/],
    ]) {
      const refused = await upload("", manifest, `/_nap/api/naps?${query}`);
      assert.equal(refused.status, 400, refused.text);
      assert.match(JSON.parse(refused.text).error, pattern);
      assert.equal(JSON.parse(refused.text).code, "sealed_conflict");
    }

    // Drafts: the same refusal, and a preview limited to the draft and Nap's own scripts.
    const draft = async (manifest) => {
      const response = await upload("", manifest, "/_nap/api/drafts?title=Draft");
      return { status: response.status, body: JSON.parse(response.text) };
    };
    const badDraft = await draft({ sealed: true, network: ["a.example.org"] });
    assert.deepEqual([badDraft.status, badDraft.body.code], [400, "sealed_conflict"]);
    const goodDraft = await draft({});
    assert.equal(goodDraft.status, 201, JSON.stringify(goodDraft.body));
    const own = `http://localhost:${port}/api/drafts/${goodDraft.body.id}/preview/`;
    const preview = await fetch(own, { headers: { "x-nap-dev-email": "elias@example.test" } });
    assert.equal(preview.status, 200);
    const previewCsp = preview.headers.get("content-security-policy");
    const sources = `${own} http://allowed.localhost:*`;
    const scripts = ["client", "client-voice", "slides", "share"]
      .map((name) => `http://localhost:${port}/_nap/${name}.js`)
      .join(" ");
    const blobData = "blob: data:";
    assert.equal(
      previewCsp,
      "sandbox allow-scripts allow-forms allow-popups allow-modals; default-src 'none'" +
        `; script-src ${sources} ${scripts} 'unsafe-inline' 'unsafe-eval' ${blobData}` +
        ["style", "img", "font", "media", "worker"]
          .map(
            (kind) =>
              `; ${kind}-src ${sources}${kind === "style" ? " 'unsafe-inline'" : ""} ${blobData}`,
          )
          .join("") +
        `; connect-src ${sources} ws://${own.slice(7)} ws://allowed.localhost:* ${blobData}` +
        `; manifest-src ${sources}; frame-src ${sources} ${blobData}; form-action ${sources}` +
        `; base-uri ${own}`,
    );

    // An ordinary nap: Nap works, nothing else is reachable.
    const ordinary = await upload("plain-report", { fetch: ["api.example.com"] });
    assert.equal(ordinary.status, 201, ordinary.text);
    assert.doesNotMatch(JSON.parse(ordinary.text).message, /Loads from/);
    let frame = await open(tab, "plain-report");
    const works = await frame.evaluate(napWorks);
    assert.deepEqual(
      { ...works, fetched: works.fetched !== "NapError 403" },
      {
        listed: 1,
        read: "hello",
        live: "live",
        server: "server",
        fetched: true,
        me: "elias@example.test",
        answer: 42,
      },
      `Nap's own endpoints: ${JSON.stringify(works)}`,
    );
    await until(() => tab.evaluate(() => window.commentsSaid === true), "comments script");
    // An extension call works, and group data stays locked: the nap is not sealed.
    assert.deepEqual(await frame.evaluate(() => nap.probe.get("x")), { sealed: false, groups: [] });
    assert.deepEqual(
      await frame.evaluate(() => nap.probe.get("revenue").catch((e) => [e.status, e.locked])),
      [403, "revenue"],
    );
    assert.ok(
      warnings.some((text) => text.includes('Add "sealed": true to nap.json')),
      warnings.join("\n"),
    );
    hits.length = 0;
    let violations = await frame.evaluate(probes, evil);
    assert.deepEqual(hits, [], `ordinary nap reached ${hits}`);
    for (const directive of [
      "connect-src",
      "img-src",
      "script-src-elem",
      "style-src-elem",
      "font-src",
      "form-action",
    ]) {
      assert.ok(violations.includes(directive), `${directive} in ${violations}`);
    }
    // The instance's hosts work for every nap; WebRTC is not the rule's business.
    hits.length = 0;
    await frame.evaluate((url) => fetch(url + "/allowed"), outside("allowed.localhost"));
    assert.deepEqual(hits, ["allowed.localhost/allowed"]);
    const rtc = (url) =>
      new Promise((resolve) => {
        const candidates = [];
        let peer;
        try {
          peer = new RTCPeerConnection({ iceServers: [{ urls: url }] });
        } catch (error) {
          return resolve(String(error));
        }
        peer.onicecandidate = (event) => event.candidate && candidates.push(event.candidate.type);
        peer.createDataChannel("x");
        peer.createOffer().then((offer) => peer.setLocalDescription(offer));
        setTimeout(() => {
          peer.close();
          resolve(candidates);
        }, 2500);
      });
    const stunUrl = `stun:127.0.0.1:${stun.address().port}`;
    stunPackets = 0;
    assert.ok((await frame.evaluate(rtc, stunUrl)).length > 0);
    assert.ok(stunPackets > 0, "an unsealed nap still uses WebRTC");

    // A nap that lists the host: every way out reaches it.
    const declared = await upload("open-report", { network: ["evil.localhost"] });
    assert.equal(declared.status, 201, declared.text);
    assert.match(JSON.parse(declared.text).message, /Loads from: evil\.localhost\./);
    frame = await open(tab, "open-report");
    hits.length = 0;
    violations = await frame.evaluate(probes, evil);
    assert.deepEqual(
      [...new Set(hits)].sort(),
      WAYS_OUT.map((path) => `evil.localhost/${path}`).sort(),
      `listed host: ${violations}`,
    );

    // A sealed nap: Nap still works; outside, only the instance's hosts, even the ones the
    // instance gives it by name. No nap.fetch, no WebRTC, no popups; links ask first.
    const sealed = await upload("sealed-report", { sealed: true });
    assert.equal(sealed.status, 201, sealed.text);
    frame = await open(tab, "sealed-report");
    const sealedWorks = await frame.evaluate(napWorks);
    assert.deepEqual(
      { ...sealedWorks, fetched: sealedWorks.fetched },
      { ...works, fetched: "NapError 403" },
      "a sealed nap's own endpoints",
    );
    assert.deepEqual(await frame.evaluate(() => nap.probe.get("revenue")), {
      sealed: true,
      groups: ["revenue"],
    });
    hits.length = 0;
    await frame.evaluate(probes, evil);
    await frame.evaluate((url) => fetch(url + "/allowed"), outside("allowed.localhost"));
    assert.deepEqual(hits, ["allowed.localhost/allowed"], `sealed nap reached ${hits}`);
    assert.equal(
      await frame.evaluate(
        async () => (await fetch(location.href.replace(/[^/]*$/, "_nap/rtc"))).status,
      ),
      403,
    );
    stunPackets = 0;
    assert.deepEqual(await frame.evaluate(rtc, stunUrl), [], "no ICE candidates");
    assert.equal(stunPackets, 0, "no STUN packets");
    // Popups do nothing by themselves.
    const popups = [];
    context.on("page", (opened) => popups.push(opened));
    assert.equal(await frame.evaluate((url) => window.open(url), evil + "/popup"), null);
    await frame.evaluate(() => {
      const link = document.createElement("a");
      link.href = "https://reports.example.org/blank";
      link.target = "_blank";
      link.click();
    });
    await tab.waitForTimeout(500);
    assert.equal(popups.length, 0);
    // A click on a link asks in Nap's dialog; Cancel (the default) and Escape open nothing.
    const dialog = tab.getByRole("dialog", { name: "Open a link to another site?" });
    await frame.locator("#out").click();
    await dialog.waitFor();
    assert.equal(await dialog.locator(".host").textContent(), "reports.example.org");
    assert.ok(
      await dialog
        .getByRole("button", { name: "Cancel" })
        .evaluate((b) => b === document.activeElement),
    );
    // Messages while it is open are ignored: one dialog at a time.
    await frame.evaluate(() =>
      parent.postMessage({ type: "nap:open", url: "https://other.example.org/" }, "*"),
    );
    assert.equal(await tab.locator("dialog").count(), 1);
    await shots?.("link", tab);
    // The page behind is inert: Tab moves between the dialog's buttons (and the browser's own UI).
    for (let i = 0; i < 3; i++) {
      await tab.keyboard.press("Tab");
      assert.ok(
        await dialog.evaluate(
          (d) => d.contains(document.activeElement) || document.activeElement === document.body,
        ),
        "focus stays out of the page behind",
      );
    }
    await tab.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await frame.locator("#out").click();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(popups.length, 0);
    // What the page posts itself is checked: no javascript:, http:, or credentials.
    for (const url of [
      "javascript:alert(1)",
      "http://reports.example.org/",
      "https://a:b@reports.example.org/",
    ]) {
      await frame.evaluate((url) => parent.postMessage({ type: "nap:open", url }, "*"), url);
    }
    await tab.waitForTimeout(300);
    assert.equal(await tab.locator("dialog").count(), 0);
    // A long URL shows its middle cut, and the whole of it on request.
    const long = `https://reports.example.org/${"q".repeat(300)}?token=end`;
    await frame.evaluate((url) => parent.postMessage({ type: "nap:open", url }, "*"), long);
    await dialog.waitFor();
    assert.match(await dialog.locator("p.url").first().textContent(), /…q+\?token=end$/);
    await shots?.("link-long", tab);
    await dialog.getByText("Show the whole link").click();
    assert.equal(await dialog.locator("details p.url").textContent(), long);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    // Open opens it in a new tab, without an opener.
    await context.route("https://reports.example.org/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>Report</title>" }),
    );
    await frame.locator("#out").click();
    const [opened] = await Promise.all([
      context.waitForEvent("page"),
      dialog.getByRole("button", { name: "Open" }).click(),
    ]);
    await opened.waitForLoadState();
    assert.equal(opened.url(), LINK);
    assert.equal(await opened.evaluate(() => window.opener), null);
    await opened.close();
    // A blocked navigation of the frame itself reaches nothing either (last: it ends the frame).
    hits.length = 0;
    await frame.evaluate((url) => (location.href = url + "/navigate"), evil).catch(() => {});
    await tab.waitForTimeout(1000);
    assert.deepEqual(hits, []);

    // Sealed by the instance's list, before its nap.json says so.
    const listed = await upload("listed-report", {});
    assert.equal(listed.status, 201, listed.text);
    frame = await open(tab, "listed-report");
    assert.deepEqual(await frame.evaluate(() => nap.probe.get("x")), {
      sealed: true,
      groups: ["revenue"],
    });
    assert.equal(
      await tab.locator("iframe[data-nap-content]").getAttribute("sandbox"),
      "allow-scripts allow-forms allow-modals allow-downloads",
    );

    // The owner sees which of their naps are sealed.
    await tab.goto(`http://localhost:${port}/`);
    const row = (name) => tab.getByRole("button", { name: `Open ${name}` });
    await row("Sealed report").waitFor();
    assert.ok(await tab.getByText("Sealed ·").first().isVisible());
    await shots?.("dashboard", tab);
  } finally {
    await tab.close();
    server.closeAllConnections();
    server.close();
    stun.close();
  }
}
