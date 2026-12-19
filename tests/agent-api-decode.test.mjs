import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:workers") {
      return {
        url: "data:text/javascript,export const env = {}; export class DurableObject {}",
        shortCircuit: true,
      };
    }
    const virtual = {
      "virtual:nap-instance-content": "export const instructions = {}; export const kitFiles = [];",
      "virtual:nap-extensions": "export const extensions = []; export const groups = {};",
      "virtual:nap-client":
        "export const client = ''; export const slides = ''; export const voice = ''; export const voiceVersion = '';",
      "virtual:nap-comments-frame": "export default '';",
    }[specifier];
    if (virtual !== undefined) {
      return { url: `data:text/javascript,${encodeURIComponent(virtual)}`, shortCircuit: true };
    }
    if (specifier.endsWith("?raw")) {
      return { url: "data:text/javascript,export default ''", shortCircuit: true };
    }
    if (specifier === "~/lib/app-template") {
      return {
        url: "data:text/javascript,export function appTemplateFiles() { return []; }",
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
const { handleAgentApi } = await import("../src/lib/agent-api.ts");
const { respond } = await import("../src/server/runtime.ts");

const OWNER = "owner@example.com";
const TOKEN = `nap_${"a".repeat(43)}`;

function setup() {
  const sqlite = new DatabaseSync(":memory:");
  for (const file of readdirSync("migrations").sort()) {
    sqlite.exec(readFileSync(`migrations/${file}`, "utf8"));
  }
  const now = new Date().toISOString();
  const hash = createHash("sha256").update(TOKEN).digest("hex");
  sqlite.exec(`INSERT INTO profiles (email, display_name, last_seen_at)
      VALUES ('${OWNER}', 'Olle Owner', '${now}');
    INSERT INTO sites (slug, title, created_by_email, updated_by_email, current_version, sort_order,
      visibility)
      VALUES ('quiz', 'Quiz', '${OWNER}', '${OWNER}', 'v1', 1, 'private');
    INSERT INTO versions (id, site_slug, uploaded_by_email, file_count, total_bytes)
      VALUES ('v1', 'quiz', '${OWNER}', 0, 0);
    INSERT INTO agent_tokens (id, token_hash, email, client_name)
      VALUES ('t1', '${hash}', '${OWNER}', 'Test');`);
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
  return { env: { DB } };
}

test("agent API file paths: malformed percent-encoding is a 400, not a 500", async () => {
  const { env } = setup();
  const response = await respond(
    env,
    handleAgentApi(
      new Request("https://nap.test/_nap/api/naps/quiz/files/%E0%A4%A", {
        headers: { authorization: `Bearer ${TOKEN}` },
      }),
    ),
  );
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Bad path" });
});
