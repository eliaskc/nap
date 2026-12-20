import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { instanceContentModuleSource, instanceInstructions, kitFiles } from "../scripts/lib/kit.ts";
import { withInstanceText } from "../scripts/lib/instance-text.ts";
import { checkThemes, themesHead } from "../kit/scripts/themes.ts";

function project(files) {
  const root = mkdtempSync(join(tmpdir(), "nap-kit-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}
const byPath = (files) => Object.fromEntries(files.map((file) => [file.path, file]));

test("the kit is kit/ without what installing and building leave behind", () => {
  const root = project({
    "kit/KIT.md": "# Kit\n",
    "kit/gitignore": "dist\n",
    "kit/src/App.tsx": "export default 1\n",
    "kit/node_modules/x/index.js": "",
    "kit/dist/index.html": "",
  });
  const files = byPath(kitFiles(root));
  assert.deepEqual(Object.keys(files).sort(), [".gitignore", "KIT.md", "src/App.tsx"]);
  assert.equal(files["KIT.md"].content, "# Kit\n");
  assert.equal(files["KIT.md"].encoding, "utf8");
});

test("an instance replaces and adds kit files, fonts as base64, and adds to KIT.md", () => {
  const root = project({
    "kit/KIT.md": "# Kit\n",
    "kit/theme.json": '{"default":"neutral"}',
    "kit/src/theme/instance.css": "/* empty */",
    "instance/kit/theme.json": '{"default":"plain"}',
    "instance/kit/src/theme/instance.css": ":root{}",
    "instance/kit/src/assets/fonts/a.woff2": Buffer.from([0, 1, 2, 255]),
    "instance/kit/src/kit/logo.tsx": "export const Logo = 1\n",
    "instance/instructions/kit.md": "Themes: plain.\n",
    "instance/instructions/design.md": "Write in English.\n",
  });
  const files = byPath(kitFiles(root));
  assert.equal(files["theme.json"].content, '{"default":"plain"}');
  assert.equal(files["src/theme/instance.css"].content, ":root{}");
  assert.equal(files["src/kit/logo.tsx"].content, "export const Logo = 1\n");
  assert.deepEqual(files["src/assets/fonts/a.woff2"], {
    path: "src/assets/fonts/a.woff2",
    content: Buffer.from([0, 1, 2, 255]).toString("base64"),
    encoding: "base64",
  });
  assert.equal(files["KIT.md"].content, "# Kit\n\n## On this Nap\n\nThemes: plain.\n");
  assert.deepEqual(Object.keys(instanceInstructions(root)).sort(), ["design", "kit"]);
  // kit.md is in KIT.md already, so it is not also added to the kit topic.
  const source = instanceContentModuleSource(root);
  assert.match(source, /export const instructions = \{"design":"Write in English\.\\n"\};/);
});

test("instance instructions are topics by name", () => {
  assert.deepEqual(instanceInstructions(project({})), {});
  assert.throws(
    () => instanceInstructions(project({ "instance/instructions/My Topic.md": "" })),
    /topics are <name>\.md/,
  );
  assert.equal(withInstanceText("# A\n", undefined), "# A\n");
  assert.equal(withInstanceText("# A\n", "  \n"), "# A\n");
});

test("Nap's own kit has a guide, a neutral theme, and no instance themes", () => {
  const root = new URL("..", import.meta.url).pathname;
  const read = (path) => readFileSync(join(root, "kit", path), "utf8");
  assert.match(read("KIT.md"), /^# Nap kit/);
  assert.deepEqual(JSON.parse(read("theme.json")), {
    default: "neutral",
    themes: [{ id: "neutral", label: "Neutral" }],
  });
  assert.doesNotMatch(read("src/theme/instance.css").replace(/\/\*[\s\S]*?\*\//g, ""), /\S/);
  assert.match(read("src/theme/tokens.css"), /--bg:/);
  // A deck loads Nap's slides shell by the one path Nap serves it at.
  assert.match(read("slides.html"), /<script src="\/_nap\/slides\.js" defer><\/script>/);
});

test("seasonal themes: the default in season, not offered outside it", () => {
  const file = {
    default: "goblin",
    themes: [
      { id: "goblin", label: "Gren Goblins" },
      { id: "julkoftan", label: "Julkoftan", season: { from: "advent", to: "01-13" } },
    ],
  };
  checkThemes(file);
  const { theme, head } = themesHead(file);
  assert.equal(theme, "goblin");
  const code = head.replace(/^<script>|<\/script>$/g, "");

  function open(now) {
    const root = {
      attrs: {},
      setAttribute(name, value) {
        this.attrs[name] = value;
      },
    };
    const added = [];
    const document = {
      documentElement: root,
      head: { appendChild: (node) => added.push(node) },
      createElement: () => ({
        attrs: {},
        setAttribute(name, value) {
          this.attrs[name] = value;
        },
      }),
    };
    class FakeDate extends Date {
      constructor(...args) {
        if (args.length) super(...args);
        else super(now);
      }
    }
    new Function("document", "Date", code)(document, FakeDate);
    const meta = added[0];
    return {
      theme: root.attrs["data-theme"],
      list: meta?.content,
      until: meta && Number(meta.attrs["data-until"]),
    };
  }
  const end = (y) => new Date(y, 0, 14).getTime();
  // 2026: Advent starts Sunday 29 November.
  assert.deepEqual(open(new Date(2026, 10, 28, 23, 59)), {
    theme: "goblin",
    list: undefined,
    until: undefined,
  });
  assert.deepEqual(open(new Date(2026, 10, 29)), {
    theme: "julkoftan",
    list: "goblin=Gren Goblins,julkoftan=Julkoftan",
    until: end(2027),
  });
  assert.equal(open(new Date(2026, 11, 24)).theme, "julkoftan");
  assert.deepEqual(open(new Date(2027, 0, 13, 23, 59)).until, end(2027));
  assert.equal(open(new Date(2027, 0, 14)).theme, "goblin");
  assert.equal(open(new Date(2027, 6, 1)).theme, "goblin");
  // Christmas on a Sunday (2022): Advent starts 27 November. On a Monday (2028): 3 December.
  assert.equal(open(new Date(2022, 10, 26)).theme, "goblin");
  assert.equal(open(new Date(2022, 10, 27)).theme, "julkoftan");
  assert.equal(open(new Date(2028, 11, 2)).theme, "goblin");
  assert.equal(open(new Date(2028, 11, 3)).theme, "julkoftan");

  // Fixed days, and a theme.json without seasons is as before.
  const summer = {
    default: "a",
    themes: [
      { id: "a", label: "A" },
      { id: "b", label: "B", season: { from: "06-01", to: "08-31" } },
    ],
  };
  assert.equal(themesHead(summer).head.includes("<script>"), true);
  assert.deepEqual(
    themesHead({
      default: "a",
      themes: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
    }),
    {
      theme: "a",
      head: '<meta name="nap-themes" content="a=A,b=B" />',
    },
  );
  assert.deepEqual(themesHead({ default: "a", themes: [{ id: "a", label: "A" }] }), {
    theme: "a",
    head: "",
  });
  assert.throws(() => checkThemes({ ...file, default: "julkoftan" }), /cannot have a season/);
  assert.throws(
    () =>
      checkThemes({
        default: "a",
        themes: [
          { id: "a", label: "A" },
          { id: "b", label: "B", season: { from: "12-1", to: "01-13" } },
        ],
      }),
    /use "advent" or MM-DD/,
  );
});

test("the tile recipes in KIT.md are the code in the kit's TileRecipes example", () => {
  const guide = readFileSync(new URL("../kit/KIT.md", import.meta.url), "utf8");
  const code = readFileSync(
    new URL("../kit/src/examples/TileRecipes.tsx", import.meta.url),
    "utf8",
  );
  const recipes = guide.slice(
    guide.indexOf("\n### Recipes\n"),
    guide.indexOf("\n### Before you ship a board\n"),
  );
  const blocks = [...recipes.matchAll(/```tsx\n([\s\S]*?)\n```/g)].map((match) => match[1]);
  assert.ok(blocks.length >= 5, "KIT.md has its recipes");
  for (const block of blocks)
    assert.ok(code.includes(block), `not in TileRecipes.tsx:\n${block.slice(0, 80)}`);
});
