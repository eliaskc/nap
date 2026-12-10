import test from "node:test";
import assert from "node:assert/strict";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const { verifiedAccessRequest, withoutIdentity } = await import("../src/lib/access-jwt.ts");

const ISSUER = "https://team.cloudflareaccess.com";
const AUD = "app-audience";
const { publicKey, privateKey } = await generateKeyPair("RS256");
const other = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url === `${ISSUER}/cdn-cgi/access/certs`) {
    return new Response(JSON.stringify({ keys: [jwk] }), {
      headers: { "content-type": "application/json" },
    });
  }
  return realFetch(input, init);
};

const sign = (claims, { key = privateKey, aud = AUD, iss = ISSUER, exp = "5m" } = {}) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(iss)
    .setAudience(aud)
    .setIssuedAt()
    .setExpirationTime(exp)
    .sign(key);

const request = (headers) => new Request("https://nap.test/", { headers });
const check = { issuer: ISSUER, audience: AUD };

test("a valid Access JWT sets only the email it proves", async () => {
  const token = await sign({ email: "anna@example.com" });
  const verified = await verifiedAccessRequest(
    request({
      "cf-access-jwt-assertion": token,
      "cf-access-authenticated-user-email": "boss@example.com",
      "x-nap-dev-email": "boss@example.com",
    }),
    check,
  );
  assert.ok(verified);
  assert.equal(verified.headers.get("cf-access-authenticated-user-email"), "anna@example.com");
  assert.equal(verified.headers.get("x-nap-dev-email"), null);
});

test("requests without a valid JWT for this application are refused", async () => {
  const email = { "cf-access-authenticated-user-email": "boss@example.com" };
  assert.equal(await verifiedAccessRequest(request(email), check), null);
  const cases = [
    await sign({ email: "a@example.com" }, { aud: "another-app" }),
    await sign({ email: "a@example.com" }, { iss: "https://other.cloudflareaccess.com" }),
    await sign({ email: "a@example.com" }, { key: other.privateKey }),
    await sign({ email: "a@example.com" }, { exp: Math.floor(Date.now() / 1000) - 60 }),
    // A service token names no person.
    await sign({ common_name: "service.access" }),
    "not-a-jwt",
  ];
  for (const token of cases) {
    const result = await verifiedAccessRequest(
      request({ ...email, "cf-access-jwt-assertion": token }),
      check,
    );
    assert.equal(result, null);
  }
});

test("withoutIdentity drops every identity header", () => {
  const clean = withoutIdentity(
    request({
      "cf-access-authenticated-user-email": "a@example.com",
      "cf-access-authenticated-user-name": "A",
      "cf-access-jwt-assertion": "x",
      "x-nap-dev-email": "a@example.com",
      accept: "text/html",
    }),
  );
  for (const name of [
    "cf-access-authenticated-user-email",
    "cf-access-authenticated-user-name",
    "cf-access-jwt-assertion",
    "x-nap-dev-email",
  ]) {
    assert.equal(clean.headers.get(name), null);
  }
  assert.equal(clean.headers.get("accept"), "text/html");
});
