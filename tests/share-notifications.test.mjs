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
const { updateSiteAccess, transferOwnership } = await import("../src/lib/site-access.ts");
const { handleSlackHook } = await import("../src/lib/access-slack.ts");
const { respond, runNap } = await import("../src/server/runtime.ts");
const { napConfig } = await import("../nap.config.ts");

const OWNER = "owner@example.com";
const ANNA = "anna@example.com";
const BO = "bo@example.com";
const CAJ = "caj@example.com";
const SECRET = "slack-signing-secret";
const PLACE = { rootDomain: "nap.test", localOrigin: null };
const SLACK_IDS = { [OWNER]: "U_OWNER", [ANNA]: "U_ANNA", [BO]: "U_BO", [CAJ]: "U_CAJ" };
const SLACK_EMAILS = Object.fromEntries(Object.entries(SLACK_IDS).map(([e, id]) => [id, e]));

function setup() {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of readdirSync("migrations").sort()) {
    sqlite.exec(readFileSync(`migrations/${file}`, "utf8"));
  }
  sqlite.exec(`INSERT INTO profiles (email, display_name) VALUES ('${OWNER}', 'Olle Owner'),
      ('${ANNA}', 'Anna Andersson'), ('${BO}', NULL), ('${CAJ}', 'Caj');
    INSERT INTO sites (slug, title, created_by_email, updated_by_email, current_version, sort_order,
      visibility)
      VALUES ('quiz', 'Quiz <3', '${OWNER}', '${OWNER}', 'v1', 1, 'private');`);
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
    async batch(statements) {
      return Promise.all(statements.map((statement) => statement.run()));
    },
  };
  const env = {
    DB,
    NAP_ROOT_DOMAIN: "nap.test",
    // Whatever the instance's content domain, naps on their own host are at <name>.nap.test.
    NAP_CONTENT_DOMAIN: "nap.test",
    NAP_SLACK_BOT_TOKEN: "xoxb-test",
    NAP_SLACK_SIGNING_SECRET: SECRET,
  };
  return { sqlite, env };
}

/** Fakes Slack: the Web API and response URLs. Returns what was posted. */
function fakeSlack() {
  const posts = [];
  const responses = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://hooks.slack.com/")) {
      responses.push(JSON.parse(init.body));
      return new Response("ok");
    }
    const method = String(url).replace("https://slack.com/api/", "");
    const body = init.headers["content-type"].startsWith("application/json")
      ? JSON.parse(init.body)
      : Object.fromEntries(new URLSearchParams(init.body));
    if (method === "users.lookupByEmail") {
      const id = SLACK_IDS[body.email];
      return Response.json(
        id ? { ok: true, user: { id } } : { ok: false, error: "users_not_found" },
      );
    }
    if (method === "users.info") {
      return Response.json({ ok: true, user: { profile: { email: SLACK_EMAILS[body.user] } } });
    }
    if (method === "chat.postMessage") {
      posts.push(body);
      return Response.json({ ok: true, channel: "D1", ts: "1.1" });
    }
    return Response.json({ ok: false, error: "unknown_method" });
  };
  return { posts, responses, restore: () => (globalThis.fetch = realFetch) };
}

const share = (env, emails, visibility = "selected", as = OWNER) =>
  runNap(env, updateSiteAccess({ email: as, name: as }, "quiz", { visibility, emails }));

const recipients = (posts) => posts.map((post) => post.channel).sort();

let slack;
const before = napConfig.shareNotifications;
test.beforeEach(() => {
  napConfig.shareNotifications = { channels: ["slack"] };
  slack = fakeSlack();
});
test.afterEach(() => {
  slack.restore();
  napConfig.shareNotifications = before;
});

test("people added to a nap hear about it once, and nobody else does", async () => {
  const { env } = setup();
  await share(env, [ANNA, OWNER]);
  assert.deepEqual(recipients(slack.posts), ["U_ANNA"]);
  const [post] = slack.posts;
  assert.equal(post.text, "Olle Owner shared Quiz <3 with you");
  assert.match(
    post.blocks[0].text.text,
    /\*Olle Owner\* shared \*<https:\/\/nap\.test\/quiz\|Quiz &lt;3>\*/,
  );
  assert.deepEqual(
    post.blocks[0].accessory.options.map((option) => option.value),
    ["mute:quiz", "email:quiz"],
  );
  assert.equal(post.blocks[1].elements[0].url, "https://nap.test/quiz");

  // Saving again, adding someone, and taking Anna off and back on: only Bo is new.
  await share(env, [ANNA, BO]);
  await share(env, [BO]);
  await share(env, [ANNA, BO]);
  assert.deepEqual(recipients(slack.posts), ["U_ANNA", "U_BO"]);

  // Sharing with everyone tells nobody.
  await share(env, [], "everyone");
  assert.equal(slack.posts.length, 2);
});

test("off unless the instance turns it on", async () => {
  const { env } = setup();
  napConfig.shareNotifications = undefined;
  await share(env, [ANNA]);
  assert.equal(slack.posts.length, 0);
});

test("people invited before it was turned on count as told", async () => {
  const { sqlite, env } = setup();
  sqlite.exec(`UPDATE sites SET visibility = 'selected';
    DELETE FROM share_notices;
    INSERT INTO site_viewers (site_slug, email) VALUES ('quiz', 'Anna@Example.com');`);
  sqlite.exec(readFileSync("migrations/0039_share_notifications.sql", "utf8"));
  await share(env, [ANNA, BO]);
  assert.deepEqual(recipients(slack.posts), ["U_BO"]);
});

test("the previous owner gets no share message after a transfer", async () => {
  const { env } = setup();
  await runNap(env, transferOwnership({ email: OWNER, name: OWNER }, "quiz", { email: ANNA }));
  await share(env, [OWNER, BO], "selected", ANNA);
  assert.deepEqual(recipients(slack.posts), ["U_BO"]);
});

async function sign(body) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`v0:${timestamp}:${body}`),
  );
  const hex = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
  return { timestamp, signature: `v0=${hex}` };
}

async function click(env, user, action) {
  const body = new URLSearchParams({
    payload: JSON.stringify({
      type: "block_actions",
      user: { id: user },
      response_url: "https://hooks.slack.com/actions/T/1/x",
      actions: [action],
    }),
  }).toString();
  const { timestamp, signature } = await sign(body);
  return respond(
    env,
    handleSlackHook(
      new Request("https://nap.test/_nap/hooks/slack", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-slack-request-timestamp": timestamp,
          "x-slack-signature": signature,
        },
        body,
      }),
      PLACE,
    ),
  );
}

const menu = (value) => ({ action_id: "share:menu", selected_option: { value } });
const contextText = (message) =>
  message.blocks.find((block) => block.type === "context")?.elements[0].text ?? "";

test("Slack: mute from the message, undo, and mute again", async () => {
  const { sqlite, env } = setup();
  await share(env, [ANNA]);

  assert.equal((await click(env, "U_ANNA", menu("mute:quiz"))).status, 200);
  const muted = slack.responses.at(-1);
  assert.equal(muted.replace_original, true);
  assert.match(muted.blocks[0].text.text, /Olle Owner\* shared/);
  assert.deepEqual(
    muted.blocks[0].accessory.options.map((option) => option.value),
    ["email:quiz"],
  );
  assert.match(contextText(muted), /Muted\. You won't get these anymore.*nap\.test\/settings/);
  const undo = muted.blocks.at(-1).elements[0];
  assert.equal(undo.action_id, "share:unmute");
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM notification_mutes").get().n, 1);

  // Muted: a new nap shared with Anna says nothing.
  sqlite.exec(`INSERT INTO sites (slug, title, created_by_email, updated_by_email, current_version,
    sort_order, visibility) VALUES ('elo', 'Elo', '${OWNER}', '${OWNER}', 'v1', 2, 'private')`);
  await runNap(
    env,
    updateSiteAccess({ email: OWNER, name: OWNER }, "elo", {
      visibility: "selected",
      emails: [ANNA],
    }),
  );
  assert.equal(slack.posts.length, 1);

  await click(env, "U_ANNA", { action_id: "share:unmute", value: undo.value });
  assert.match(contextText(slack.responses.at(-1)), /Back on/);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM notification_mutes").get().n, 0);

  // Someone the message was forwarded to mutes their own, not Anna's.
  await click(env, "U_BO", menu("mute:quiz"));
  assert.deepEqual(
    sqlite
      .prepare("SELECT email FROM notification_mutes")
      .all()
      .map((row) => row.email),
    [BO],
  );
  assert.equal(slack.responses.at(-1).blocks[0].type, "context");
});

test("Slack: wishing for email counts once and keeps the messages coming", async () => {
  const { sqlite, env } = setup();
  await share(env, [ANNA]);
  await click(env, "U_ANNA", menu("email:quiz"));
  await click(env, "U_ANNA", menu("email:quiz"));
  const wished = slack.responses.at(-1);
  // The admin's name comes from the instance's config, which CI takes from instance.example.
  assert.ok(
    contextText(wished).includes(`Noted. _${napConfig.admin} plz add email instead of Slack,,,_`),
  );
  assert.deepEqual(
    wished.blocks[0].accessory.options.map((option) => option.value),
    ["mute:quiz"],
  );
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM email_wishes").get().n, 1);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM notification_mutes").get().n, 0);

  // Next share message leaves the email option out.
  await share(env, [ANNA, CAJ]);
  await click(env, "U_CAJ", menu("email:quiz"));
  sqlite.exec(`INSERT INTO sites (slug, title, created_by_email, updated_by_email, current_version,
    sort_order, visibility) VALUES ('elo', 'Elo', '${OWNER}', '${OWNER}', 'v1', 2, 'private')`);
  await runNap(
    env,
    updateSiteAccess({ email: OWNER, name: OWNER }, "elo", {
      visibility: "selected",
      emails: [ANNA],
    }),
  );
  assert.deepEqual(
    slack.posts.at(-1).blocks[0].accessory.options.map((option) => option.value),
    ["mute:elo"],
  );
});
