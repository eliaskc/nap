import test from "node:test";
import assert from "node:assert/strict";
import { napConfig } from "../nap.config.ts";
import { production as settings, productionSettings } from "../infra/production.ts";

const root = napConfig.rootDomain;

// A complete configuration that decides access with people, whatever this instance uses.
const complete = () => ({
  ...structuredClone(settings),
  people: ["you@example.com"],
  accessPolicies: undefined,
  bypassPolicy: undefined,
  accessIssuer: "https://example.cloudflareaccess.com",
  dns: [
    { name: root, type: "AAAA", content: "100::", proxied: true, ttl: 1 },
    { name: `*.${root}`, type: "AAAA", content: "100::", proxied: true, ttl: 1 },
  ],
});

test("production requires reviewed proxied DNS records for both hostnames", () => {
  // Until the account is set up, the real settings must refuse to deploy.
  if (!settings.accessIssuer)
    assert.throws(() => productionSettings(), /Invalid production settings/);
  else assert.equal(productionSettings(), settings);
  assert.throws(
    () => productionSettings({ ...complete(), dns: [] }),
    /Invalid production settings/,
  );
  const config = complete();
  assert.equal(productionSettings(config), config);
  config.dns[1].proxied = false;
  assert.throws(() => productionSettings(config), /Invalid production settings/);
});

test("production protects the root, not the naps' hosts, and needs people", () => {
  const config = complete();
  const separate = Boolean(napConfig.contentDomain && napConfig.contentDomain !== root);
  config.humanAccess.domain = `*.${root}/*`;
  config.humanAccess.destinations = [{ type: "public", uri: `*.${root}/*` }];
  assert.throws(() => productionSettings(config), /Invalid production settings/, "the root");
  config.humanAccess.domain = `${root}/*`;
  // Without a separate content domain, *.<root> is the naps' hosts, which Nap's own application
  // lets through: humanAccess must leave it out. With one, it covers old links there.
  config.humanAccess.destinations = [{ type: "public", uri: `${root}/*` }];
  if (separate) assert.throws(() => productionSettings(config), /Invalid production settings/);
  else assert.equal(productionSettings(config), config);
  config.humanAccess.destinations.push({ type: "public", uri: `*.${root}/*` });
  if (separate) assert.equal(productionSettings(config), config);
  else assert.throws(() => productionSettings(config), /Invalid production settings/);
  config.humanAccess = complete().humanAccess;
  config.people = [];
  assert.throws(() => productionSettings(config), /Invalid production settings/);
});

test("either people or existing Access policies decide who can sign in", () => {
  const withPolicies = { ...complete(), people: undefined, accessPolicies: ["policy-id"] };
  assert.equal(productionSettings(withPolicies), withPolicies);
  withPolicies.bypassPolicy = "bypass-id";
  assert.equal(productionSettings(withPolicies), withPolicies);
  assert.throws(
    () => productionSettings({ ...complete(), accessPolicies: ["policy-id"] }),
    /Invalid production settings/,
    "not both",
  );
  assert.throws(
    () => productionSettings({ ...complete(), people: undefined }),
    /Invalid production settings/,
    "not neither",
  );
  assert.throws(
    () => productionSettings({ ...complete(), bypassPolicy: "bypass-id" }),
    /Invalid production settings/,
    "bypassPolicy only with accessPolicies",
  );
});
