// Sealed naps with the network rule on: what extensions, WebRTC, nap.fetch, and shared
// collections give them, decided on the server from the live version and the instance.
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
// The rule is read once, when network.ts loads.
const { napConfig } = await import("../nap.config.ts");
napConfig.network = { allow: ["fonts.example.org"], sealed: ["listed", "hosted"] };
const { handleExtensionRequest } = await import("../src/lib/extensions.ts");
const { handleRtcRequest } = await import("../src/lib/site-rtc.ts");
const { handleSiteFetch } = await import("../src/lib/site-fetch.ts");
const { handleSiteDataRequest } = await import("../src/lib/site-data.ts");
const { respond } = await import("../src/server/runtime.ts");

const OWNER = "owner@example.com";
const GROUPS = { revenue: [OWNER] };

function environment() {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of readdirSync("migrations").sort()) {
    sqlite.exec(readFileSync(`migrations/${file}`, "utf8"));
  }
  sqlite.exec(`INSERT INTO profiles (email) VALUES ('${OWNER}');
    INSERT INTO sites (slug, title, created_by_email, updated_by_email, current_version, sort_order,
      visibility, kind)
      VALUES ('plain', 'Plain', '${OWNER}', '${OWNER}', 'v1', 1, 'private', 'artifact'),
             ('sealed', 'Sealed', '${OWNER}', '${OWNER}', 'v1', 2, 'private', 'artifact'),
             ('listed', 'Listed', '${OWNER}', '${OWNER}', 'v1', 3, 'private', 'artifact'),
             ('hosted', 'Hosted', '${OWNER}', '${OWNER}', 'v1', 4, 'private', 'site'),
             ('flaky', 'Flaky', '${OWNER}', '${OWNER}', 'v1', 5, 'private', 'artifact');`);
  const DB = {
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
  };
  // nap.json of each live version. The sealed one also grants its scores to "plain", which a
  // sealed nap may not (refused at publish, ignored here).
  const manifests = {
    "sites/sealed/versions/v1/nap.json": {
      sealed: true,
      fetch: ["api.example.com"],
      data: { allow: { plain: ["scores"] } },
    },
    "sites/plain/versions/v1/nap.json": {
      fetch: ["api.example.com"],
      data: { allow: { sealed: ["scores"] } },
    },
    "sites/hosted/versions/v1/nap.json": { sealed: true },
  };
  const SITES = {
    async get(key) {
      if (key.startsWith("sites/flaky/")) throw new Error("R2 is down");
      const value = manifests[key];
      return value ? { json: async () => value, text: async () => JSON.stringify(value) } : null;
    },
    async head() {
      return null;
    },
    async put() {
      return {};
    },
  };
  return { DB, SITES };
}

/** Says what Nap told it, and answers "locked" without the revenue group. */
const probe = {
  name: "probe",
  types: null,
  instructions: null,
  server: {
    summary: "Probe",
    async handle(request, context) {
      if (context.path === "revenue" && !context.viewer.groups.includes("revenue")) {
        return Response.json(
          { error: "Revenue is only for the revenue group.", locked: "revenue" },
          { status: 403 },
        );
      }
      return Response.json({ sealed: context.sealed, groups: context.viewer.groups });
    },
  },
};

function extension(env, slug, path = "probe/x") {
  const request = new Request(`https://nap.test/_nap/frame/t/_nap/ext/${path}`);
  return respond(
    env,
    handleExtensionRequest([probe], slug, request, { email: OWNER, name: OWNER }, path, {
      frame: slug !== "hosted",
      groups: GROUPS,
    }),
  );
}

test("only a sealed nap's extension calls hear the viewer's groups", async () => {
  const env = environment();
  const heard = async (slug) => (await extension(env, slug)).json();
  assert.deepEqual(await heard("plain"), { sealed: false, groups: [] });
  assert.deepEqual(await heard("sealed"), { sealed: true, groups: ["revenue"] });
  assert.deepEqual(
    await heard("listed"),
    { sealed: true, groups: ["revenue"] },
    "the instance's list",
  );
  // The instance lists a nap on its own host: it cannot be sealed, whatever its nap.json says.
  assert.deepEqual(await heard("hosted"), { sealed: false, groups: [] });
});

test("locked only for want of sealing says so, for the author", async () => {
  const env = environment();
  const unsealed = await extension(env, "plain", "probe/revenue");
  assert.equal(unsealed.status, 403);
  assert.deepEqual(await unsealed.json(), {
    error: "Revenue is only for the revenue group.",
    locked: "revenue",
    code: "unsealed",
  });
  const sealed = await extension(env, "sealed", "probe/revenue");
  assert.equal(sealed.status, 200);
});

test("when nap.json cannot be read, the groups are withheld, and the author is not told to seal", async () => {
  const env = environment();
  assert.deepEqual(await (await extension(env, "flaky")).json(), { sealed: false, groups: [] });
  const locked = await extension(env, "flaky", "probe/revenue");
  assert.equal(locked.status, 403);
  assert.equal((await locked.json()).code, undefined);
});

test("a sealed nap gets no TURN servers and no nap.fetch, whatever its nap.json lists", async () => {
  const env = environment();
  const identity = { email: OWNER, name: OWNER };
  const rtc = (slug) =>
    respond(env, handleRtcRequest(slug, new Request("https://nap.test/_nap/rtc"), identity));
  assert.equal((await rtc("plain")).status, 200);
  const refused = await rtc("sealed");
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).code, "sealed");
  assert.equal((await rtc("listed")).status, 403);

  const fetched = await respond(
    env,
    handleSiteFetch(
      "sealed",
      new Request("https://nap.test/_nap/fetch?url=https://api.example.com/x"),
      OWNER,
      { frame: true },
    ),
  );
  assert.equal(fetched.status, 403);
  assert.deepEqual(await fetched.json(), {
    error: "A sealed nap cannot use nap.fetch",
    code: "sealed",
  });
});

test("a sealed nap's collections stay its own, and it still reads what others grant it", async () => {
  const env = environment();
  // `from` reads `slug`'s scores (worker.ts: /_nap/data/@<slug>/scores).
  const read = (from, slug) =>
    respond(
      env,
      handleSiteDataRequest(slug, new Request("https://nap.test/_nap/data/scores"), "scores", {
        from,
        frameIdentity: { email: OWNER, name: OWNER },
      }),
    );
  // "sealed" grants its scores to "plain" in nap.json: ignored.
  assert.equal((await read("plain", "sealed")).status, 403);
  // "plain" grants its scores to "sealed": allowed.
  assert.equal((await read("sealed", "plain")).status, 200);
});
