import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:workers") {
      return { url: "data:text/javascript,export const env = {}", shortCircuit: true };
    }
    if (specifier.startsWith("~/")) {
      return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    }
    return next(specifier, context);
  },
});
const { parseManifest, serverFor } = await import("../src/lib/site-manifest.ts");

test("nap.json: spa only when true, and only valid fetch hosts", () => {
  const none = { allow: {} };
  assert.deepEqual(parseManifest(null), {
    fetch: [],
    spa: false,
    data: none,
    servers: [],
    crossOriginIsolated: false,
    comments: true,
  });
  assert.deepEqual(parseManifest({ spa: "yes", crossOriginIsolated: "yes" }), {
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
