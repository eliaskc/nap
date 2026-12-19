import test from "node:test";
import assert from "node:assert/strict";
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
const { fetchSite, isCrossSite } = await import("../src/server/http.ts");
const { handleVisitorAccessRequest, useAccessRequestChannels } =
  await import("../src/lib/access-requests.ts");
const { respond } = await import("../src/server/runtime.ts");

const REQUEST_URL = "https://quiz.nap.test/_nap/access/request";
const request = (headers = {}) =>
  new Request(REQUEST_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: "back=%2F",
  });

test("cross-site checks fall back to Origin when Sec-Fetch-Site is missing", () => {
  assert.equal(isCrossSite(request()), false);
  assert.equal(isCrossSite(request({ "sec-fetch-site": "same-origin" })), false);
  assert.equal(isCrossSite(request({ "sec-fetch-site": "none" })), false);
  assert.equal(isCrossSite(request({ "sec-fetch-site": "same-site" })), true);
  assert.equal(isCrossSite(request({ "sec-fetch-site": "cross-site" })), true);
  assert.equal(isCrossSite(request({ origin: "https://quiz.nap.test" })), false);
  assert.equal(isCrossSite(request({ origin: "https://evil.test" })), true);
  assert.equal(isCrossSite(request({ origin: "null" })), true);
  assert.equal(fetchSite(request()), null);
  assert.equal(fetchSite(request({ origin: "https://quiz.nap.test" })), "same-origin");
  assert.equal(fetchSite(request({ origin: "https://evil.test" })), "cross-site");
});

test("access requests check Origin when Sec-Fetch-Site is missing, and still reject same-site", async () => {
  useAccessRequestChannels([]);
  const env = { DB: undefined };
  const send = (headers) =>
    respond(
      env,
      handleVisitorAccessRequest(
        "quiz",
        "request",
        request(headers),
        { email: "anna@example.com", name: "Anna" },
        { rootDomain: "nap.test", localOrigin: null },
      ),
    );

  assert.equal((await send({ origin: "https://evil.test" })).status, 403);
  assert.equal((await send({ "sec-fetch-site": "same-site" })).status, 403);
  // A same-origin Origin or no browser headers passes the check and reaches the handler.
  assert.equal((await send({ origin: "https://quiz.nap.test" })).status, 404);
  assert.equal((await send({})).status, 404);
});
