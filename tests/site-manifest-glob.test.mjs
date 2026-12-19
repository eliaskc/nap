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

const manifest = (pattern) => parseManifest({ servers: { [pattern]: "server.js" } });

test("server channel patterns keep glob semantics", () => {
  assert.equal(serverFor(manifest("game-*"), "game-"), "server.js");
  assert.equal(serverFor(manifest("game-*"), "game-42"), "server.js");
  assert.equal(serverFor(manifest("game-*"), "game"), null);
  assert.equal(serverFor(manifest("*"), ""), "server.js");
  assert.equal(serverFor(manifest("*"), "anything"), "server.js");
  for (const name of ["abc", "axbyc", "aXbYc", "abxc"]) {
    assert.equal(serverFor(manifest("a*b*c"), name), "server.js", name);
  }
  for (const name of ["ab", "ac", "bc"]) {
    assert.equal(serverFor(manifest("a*b*c"), name), null, name);
  }
  assert.equal(serverFor(manifest("**"), "anything"), "server.js");
  assert.equal(serverFor(manifest("exact"), "exact"), "server.js");
  assert.equal(serverFor(manifest("exact"), "exact2"), null);
});

test("many stars do not blow up against a long non-matching name", () => {
  const pattern = `${"*".repeat(55)}x`;
  const name = "a".repeat(4000);
  const started = performance.now();
  assert.equal(serverFor(manifest(pattern), name), null);
  assert.ok(performance.now() - started < 100, "glob match stays fast");
});
