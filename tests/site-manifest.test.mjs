import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:workers") {
      return { url: "data:text/javascript,export const env = {}", shortCircuit: true };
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
const { parseManifest, sealedConflict, serverFor } = await import("../src/lib/site-manifest.ts");

test("nap.json: spa only when true, and only valid fetch hosts", () => {
  const none = { allow: {} };
  assert.deepEqual(parseManifest(null), {
    network: [],
    sealed: false,
    fetch: [],
    spa: false,
    data: none,
    servers: [],
    crossOriginIsolated: false,
    comments: true,
  });
  assert.deepEqual(parseManifest({ spa: "yes", crossOriginIsolated: "yes" }), {
    network: [],
    sealed: false,
    fetch: [],
    spa: false,
    data: none,
    servers: [],
    crossOriginIsolated: false,
    comments: true,
  });
  assert.equal(parseManifest({ crossOriginIsolated: true }).crossOriginIsolated, true);
});

test("nap.json: comments stay on unless it says false", () => {
  assert.equal(parseManifest(null).comments, true);
  assert.equal(parseManifest({}).comments, true);
  assert.equal(parseManifest({ comments: "no" }).comments, true);
  assert.equal(parseManifest({ comments: 0 }).comments, true);
  assert.equal(parseManifest({ comments: false }).comments, false);
});

test("nap.json: fetch hosts", () => {
  const none = { allow: {} };
  assert.deepEqual(
    parseManifest({ spa: true, fetch: [" API.example.com ", "*.x.org", "bad", 3] }),
    {
      network: [],
      sealed: false,
      fetch: ["api.example.com", "*.x.org"],
      spa: true,
      data: none,
      servers: [],
      crossOriginIsolated: false,
      comments: true,
    },
  );
  assert.equal(
    parseManifest({ fetch: Array.from({ length: 30 }, (_, i) => `h${i}.com`) }).fetch.length,
    20,
  );
});

test("nap.json: data.allow keeps only valid sites and collections", () => {
  const manifest = parseManifest({
    data: { allow: { weave: ["weave", "weave", "Bad", 3], "Bad slug": ["x"], empty: [] } },
  });
  assert.deepEqual(manifest.data, { allow: { weave: ["weave"] } });
  assert.deepEqual(parseManifest({ data: { allow: ["weave"] } }).data, { allow: {} });
  const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`s${i}`, ["c"]]));
  assert.equal(Object.keys(parseManifest({ data: { allow: many } }).data.allow).length, 20);
});

test("nap.json: servers name a JavaScript file per channel pattern; the first match wins", () => {
  const manifest = parseManifest({
    servers: {
      "game-*": "/server/game.js",
      lobby: "lobby.mjs",
      "*": "fallback.js",
      "bad pattern": "x.js",
      up: "../secret.js",
      dot: "./x.js",
      css: "style.css",
      number: 3,
    },
  });
  assert.deepEqual(manifest.servers, [
    { channels: "game-*", path: "server/game.js" },
    { channels: "lobby", path: "lobby.mjs" },
    { channels: "*", path: "fallback.js" },
  ]);
  assert.equal(serverFor(manifest, "game-42"), "server/game.js");
  assert.equal(serverFor(manifest, "lobby"), "lobby.mjs");
  assert.equal(serverFor(manifest, "lobby-2"), "fallback.js");
  assert.equal(serverFor(parseManifest({ servers: { lobby: "l.js" } }), "lobby-2"), null);
  assert.deepEqual(parseManifest({ servers: ["x.js"] }).servers, []);
});

test("nap.json: network and fetch accept the same host patterns, never directives", () => {
  const hosts = [
    " API.Example.com ",
    "*.example.org",
    "a.b; script-src *",
    42,
    "https://example.org",
    "a.b:9",
    "*",
    "*.org.",
    "//foo.example",
    "a.b 'unsafe-eval'",
    `${"a".repeat(250)}.com`,
  ];
  const manifest = parseManifest({ network: hosts, fetch: hosts });
  assert.deepEqual(manifest.network, ["api.example.com", "*.example.org"]);
  assert.deepEqual(manifest.network, manifest.fetch);
  assert.equal(parseManifest({ network: Array(30).fill("a.b") }).network.length, 20);
  assert.deepEqual(parseManifest({ network: "a.b" }).network, []);
});

test("nap.json: sealed only when true, and what it cannot go with", () => {
  assert.equal(parseManifest({ sealed: "yes" }).sealed, false);
  assert.equal(parseManifest({ sealed: true }).sealed, true);
  const conflict = (value, kind = "artifact") => sealedConflict(parseManifest(value), kind);
  assert.equal(conflict({ sealed: true }), null);
  assert.equal(conflict({ network: ["a.b"], fetch: ["a.b"] }), null, "unsealed: anything goes");
  assert.equal(conflict({ sealed: false, network: ["a.b"] }, "site"), null);
  assert.match(conflict({ sealed: true }, "site"), /own host cannot be sealed/);
  assert.equal(
    conflict({ sealed: true, network: ["a.b"] }),
    'A sealed nap cannot have "network" in nap.json: it sends nothing anywhere. Remove it, or remove "sealed".',
  );
  assert.equal(
    conflict({ sealed: true, fetch: ["a.b"], data: { allow: { other: ["scores"] } } }),
    'A sealed nap cannot have "fetch" or "data.allow" in nap.json: it sends nothing anywhere. Remove them, or remove "sealed".',
  );
  // Invalid entries are dropped first, so they conflict with nothing.
  assert.equal(conflict({ sealed: true, network: ["https://a.b"] }), null);
});

const network = await import("../src/lib/network.ts");
const { networkPolicy, allowedHosts, sealedHeaders, linkedHosts, matchesHost } = network;
const FRAMED =
  "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads; frame-ancestors https://nap.test";
const SEALED =
  "sandbox allow-scripts allow-forms allow-modals allow-downloads; frame-ancestors https://nap.test";
const OWN = "frame-ancestors 'self' https://nap.test";
const PREFIX = "/_nap/frame/T0k3n";
const framed = { url: new URL(`https://nap.test${PREFIX}/index.html`), prefix: PREFIX };
const own = { url: new URL("https://board.naps.test/") };
const config = {
  allow: ["fonts.example.org"],
  naps: { board: ["tiles.example.org"], other: ["no.test"] },
};

/** The rule's directives after the base, for sources S and sockets W. */
function rule(sources, sockets, own = sources.split(" ")[0]) {
  return (
    `; default-src 'none'; script-src ${sources} 'unsafe-inline' 'unsafe-eval' blob: data:` +
    `; style-src ${sources} 'unsafe-inline' blob: data:; img-src ${sources} blob: data:` +
    `; font-src ${sources} blob: data:; media-src ${sources} blob: data:` +
    `; worker-src ${sources} blob: data:; connect-src ${sources} ${sockets} blob: data:` +
    `; manifest-src ${sources}; frame-src ${sources} blob: data:; form-action ${sources}` +
    `; base-uri ${own}`
  );
}

test("CSP with the rule off: the old headers, byte for byte", () => {
  for (const [base, place] of [
    [FRAMED, framed],
    [OWN, own],
    ["", own],
  ]) {
    assert.equal(networkPolicy(base, place, ["a.b"], false, undefined), base);
  }
  assert.deepEqual(
    allowedHosts("board", parseManifest({ network: ["a.b"] }), false, undefined),
    [],
  );
});

test("CSP: a plain nap in the frame reaches only its frame token's folder", () => {
  assert.equal(
    networkPolicy(FRAMED, framed, allowedHosts("x", parseManifest({}), false, {}), false, {}),
    FRAMED + rule(`https://nap.test${PREFIX}/`, `wss://nap.test${PREFIX}/`),
  );
});

test("CSP: a nap in the frame with the instance's, its own, and its listed hosts", () => {
  const hosts = allowedHosts(
    "board",
    parseManifest({ network: ["*.demo.org", "fonts.example.org"] }),
    false,
    config,
  );
  assert.deepEqual(hosts, ["fonts.example.org", "tiles.example.org", "*.demo.org"]);
  const sources = `https://nap.test${PREFIX}/ https://fonts.example.org https://tiles.example.org https://*.demo.org`;
  const sockets = `wss://nap.test${PREFIX}/ wss://fonts.example.org wss://tiles.example.org wss://*.demo.org`;
  assert.equal(
    networkPolicy(FRAMED, framed, hosts, false, config),
    FRAMED + rule(sources, sockets),
  );
});

test("CSP: a sealed nap gets only the instance's hosts, no WebRTC, and Connection-Allowlist", () => {
  const hosts = allowedHosts("board", parseManifest({ network: ["*.demo.org"] }), true, config);
  assert.deepEqual(hosts, ["fonts.example.org"]);
  assert.equal(
    networkPolicy(SEALED, framed, hosts, true, config),
    SEALED +
      rule(
        `https://nap.test${PREFIX}/ https://fonts.example.org`,
        `wss://nap.test${PREFIX}/ wss://fonts.example.org`,
      ) +
      "; webrtc 'block'",
  );
  assert.deepEqual(sealedHeaders(framed, hosts), {
    "connection-allowlist": `("https://nap.test${PREFIX}/*" "https://fonts.example.org/*")`,
    "x-dns-prefetch-control": "off",
  });
});

test("CSP: a nap on its own host, isolated or not, reaches its own origin", () => {
  const expected =
    OWN + rule("'self' https://tiles.example.org", "wss://board.naps.test wss://tiles.example.org");
  for (const crossOriginIsolated of [false, true]) {
    const manifest = parseManifest({ crossOriginIsolated });
    const hosts = allowedHosts("board", manifest, false, { naps: config.naps });
    assert.equal(networkPolicy(OWN, own, hosts, false, config), expected);
  }
});

test("CSP: local stages allow any port of a host, over HTTP", () => {
  const local = { url: new URL(`http://localhost:8798${PREFIX}/`), prefix: PREFIX };
  assert.equal(
    networkPolicy(FRAMED, local, ["evil.localhost"], false, {}),
    FRAMED +
      rule(
        `http://localhost:8798${PREFIX}/ http://evil.localhost:*`,
        `ws://localhost:8798${PREFIX}/ ws://evil.localhost:*`,
      ),
  );
  assert.equal(
    sealedHeaders(local, ["ok.localhost"])["connection-allowlist"],
    `("http://localhost:8798${PREFIX}/*" "http://ok.localhost:*/*")`,
  );
});

test("publish warnings: hosts of scripts and stylesheets a page loads from other sites", () => {
  const html = `<script src="https://cdn.example.com/x.js"></script><script src=//cdn2.example.com/y.js></script>
    <script src="app.js"></script><link href="https://fonts.example.org/css" rel="stylesheet">
    <link rel="icon" href="https://icons.example.net/i.png"><img src="https://img.example.net/a.png">`;
  assert.deepEqual(linkedHosts(html), ["cdn.example.com", "cdn2.example.com", "fonts.example.org"]);
  assert.equal(matchesHost("a.example.org", ["*.example.org"]), true);
  assert.equal(matchesHost("example.org", ["*.example.org"]), false);
  assert.equal(matchesHost("evil-example.org", ["*.example.org"]), false);
});
