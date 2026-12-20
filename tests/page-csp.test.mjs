import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "~/nap.config") {
      return next(new URL("../nap.config.ts", import.meta.url).href, context);
    }
    if (specifier.startsWith("~/")) {
      return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    }
    return next(specifier, context);
  },
});

globalThis.__NAP_ICON_VERSION__ = "test";

const { toolbarPage } = await import("../src/lib/nap-toolbar.ts");
const { asleepPage, noAccessPage, noAccessHeaders } = await import("../src/lib/no-access-page.ts");

const ORIGIN = "https://nap.test";
const EVIL = `${ORIGIN}/_nap/frame/x/evil.js`;

/** The source expressions of a CSP directive, or [] when it has none. */
function sources(csp, name) {
  const directive = csp
    .split(";")
    .map((part) => part.trim())
    .find((part) => part === name || part.startsWith(`${name} `));
  return directive ? directive.split(/\s+/).slice(1) : [];
}

function header(response, name) {
  return response.headers.get(name);
}

/** CSP host-source matching: same scheme, host and port; exact path or a `/` prefix. Queries ignored. */
function matches(source, url) {
  const allowed = new URL(source);
  const target = new URL(url);
  if (
    allowed.protocol !== target.protocol ||
    allowed.hostname !== target.hostname ||
    allowed.port !== target.port
  ) {
    return false;
  }
  if (allowed.pathname.endsWith("/")) return target.pathname.startsWith(allowed.pathname);
  return target.pathname === allowed.pathname;
}

function allowed(csp, url) {
  return sources(csp, "script-src").some((source) => matches(source, url));
}

function scriptSrcs(html) {
  return [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((match) => match[1]);
}

function assertPolicy(csp, html, origin = ORIGIN) {
  const script = sources(csp, "script-src");
  assert.ok(script.length > 0, "script-src has explicit sources");
  assert.ok(!script.includes("'self'"), "script-src is not 'self'");
  assert.ok(!script.includes("*"), "script-src has no wildcard");
  for (const src of scriptSrcs(html)) {
    const url = new URL(src, origin);
    assert.ok(allowed(csp, url.href), `${src} is allowed by script-src`);
  }
  assert.ok(!allowed(csp, EVIL), `${EVIL} is not allowed by script-src`);
  assert.ok(!allowed(csp, `${origin}/assets/index-abc.js`), "assets are not allowed");
  assert.ok(
    !allowed(csp, `https://evil.test/_nap/viewer.js`),
    "Nap's paths on another origin are not allowed",
  );
}

function toolbar(overrides = {}) {
  const { artifact: artifactOverrides, ...pageOverrides } = overrides;
  return toolbarPage({
    title: "My nap",
    owner: "owner@example.test",
    updatedAt: "2026-01-01T00:00:00Z",
    isOwner: true,
    frameSrc: "/_nap/frame/token/index.html",
    accessPath: "/my-nap/_nap/access",
    dashboardUrl: "/",
    origin: ORIGIN,
    artifact: {
      sandbox: "allow-scripts",
      base: "/my-nap",
      commentsPath: "/my-nap/_nap/comments",
      versionsPath: "/my-nap/_nap/versions",
      bar: true,
      ...artifactOverrides,
    },
    ...pageOverrides,
  });
}

const NO_ACCESS = {
  kind: "artifact",
  title: "My nap",
  visibility: "private",
  ownerName: "Owner Name",
  ownerEmail: "owner@example.test",
  viewerEmail: "viewer@example.test",
  dashboardUrl: "https://nap.test/",
  signOutUrl: "/cdn-cgi/access/logout",
  request: { state: "off", canRequest: true, notified: false, channel: "slack" },
  accessPath: "/my-nap/_nap/access",
  back: "/my-nap",
};

test("Nap bar page's script-src lists only its own scripts", async () => {
  const response = toolbar();
  const csp = header(response, "content-security-policy");
  const html = await response.text();
  const refs = scriptSrcs(html);
  assert.ok(refs.some((src) => src.startsWith("/_nap/viewer.js")));
  assert.ok(refs.some((src) => src.startsWith("/_nap/comments.js")));
  assert.ok(refs.some((src) => src.startsWith("/_nap/share.js")));
  assertPolicy(csp, html);
  assert.deepEqual(
    sources(csp, "script-src").sort(),
    [`${ORIGIN}/_nap/viewer.js`, `${ORIGIN}/_nap/comments.js`, `${ORIGIN}/_nap/share.js`].sort(),
  );
  assert.ok(csp.includes("default-src 'none'"));
  assert.ok(csp.includes("connect-src 'self'"));
  assert.ok(csp.includes("frame-src 'self'"));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.ok(csp.includes("base-uri 'none'"));
  assert.ok(csp.includes("form-action 'none'"));
});

test("Nap bar page allows only the scripts it loads in each mode", async () => {
  for (const [name, overrides, expected] of [
    ["not owner", { isOwner: false }, [`${ORIGIN}/_nap/viewer.js`, `${ORIGIN}/_nap/comments.js`]],
    [
      "comments off",
      { artifact: { commentsPath: undefined } },
      [`${ORIGIN}/_nap/viewer.js`, `${ORIGIN}/_nap/share.js`],
    ],
    ["bar off", { artifact: { bar: false } }, [`${ORIGIN}/_nap/viewer.js`]],
  ]) {
    const response = toolbar(overrides);
    const csp = header(response, "content-security-policy");
    const html = await response.text();
    assertPolicy(csp, html);
    assert.deepEqual(sources(csp, "script-src").sort(), expected.sort(), name);
  }
});

test("Nap bar page for a nap on its own host allows Nap's root scripts only", async () => {
  const response = toolbar({
    frameSrc: "https://my-nap.nap.test/",
    isOwner: true,
    artifact: {
      sandbox: "allow-scripts allow-same-origin",
      commentsPath: undefined,
      versionsPath: undefined,
      host: {
        origin: "https://my-nap.nap.test",
        entry: "entry",
        renewPath: "/my-nap/_nap/host",
      },
    },
  });
  const csp = header(response, "content-security-policy");
  const html = await response.text();
  assertPolicy(csp, html);
  assert.ok(csp.includes("connect-src 'self' https://my-nap.nap.test"));
  assert.ok(csp.includes("frame-src 'self' https://my-nap.nap.test"));
  assert.ok(csp.includes("form-action https://my-nap.nap.test"));
});

test("no-access page's script-src allows only /_nap/access.js", async () => {
  const html = noAccessPage(NO_ACCESS);
  const headers = noAccessHeaders(ORIGIN);
  const csp = headers["content-security-policy"];
  const refs = scriptSrcs(html);
  assert.equal(refs.length, 1);
  assert.ok(refs[0].startsWith("/_nap/access.js"));
  assertPolicy(csp, html);
  assert.deepEqual(sources(csp, "script-src"), [`${ORIGIN}/_nap/access.js`]);
  assert.ok(csp.includes("default-src 'none'"));
  assert.ok(csp.includes("connect-src 'self'"));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.ok(csp.includes("base-uri 'none'"));
  assert.ok(csp.includes("form-action 'self'"));
  assert.ok(!allowed(csp, `${ORIGIN}/_nap/viewer.js`));
});

test("the wake page escapes names and permits only a same-origin form, with no script", async () => {
  const nap = {
    title: "</title><script>bad()</script>",
    ownerName: "<b>Owner</b>",
    createdByEmail: "owner@example.com",
    lastActiveAt: "2024-01-02T00:00:00.000Z",
  };
  for (const canWake of [false, true]) {
    const page = asleepPage(nap, 1, canWake);
    const csp = header(page, "content-security-policy");
    assert.deepEqual(sources(csp, "default-src"), ["'none'"]);
    assert.deepEqual(sources(csp, "script-src"), []);
    assert.deepEqual(sources(csp, "frame-ancestors"), ["'none'"]);
    assert.deepEqual(sources(csp, "form-action"), ["'self'"]);
    const html = await page.text();
    assert.doesNotMatch(html, /<script|<b>/);
    assert.equal(html.includes('<form method="post">'), canWake);
    assert.equal(html.includes(nap.createdByEmail), !canWake);
  }
});

test("Nap bar page of a sealed nap: no popups, no opener, and a frame that stays in its token", async () => {
  const plain = toolbar();
  assert.equal(header(plain, "cross-origin-opener-policy"), null);
  assert.doesNotMatch(await plain.text(), /data-sealed|dialog\.nap-open/);

  const sealed = toolbar({
    artifact: {
      sandbox: "allow-scripts allow-forms allow-modals allow-downloads",
      sealed: true,
      framePath: "/_nap/frame/token/",
      bar: false,
    },
  });
  const csp = header(sealed, "content-security-policy");
  const html = await sealed.text();
  assert.deepEqual(sources(csp, "frame-src"), [`${ORIGIN}/_nap/frame/token/`]);
  assert.equal(header(sealed, "cross-origin-opener-policy"), "same-origin");
  assert.match(
    html,
    /data-sealed\s+sandbox="allow-scripts allow-forms allow-modals allow-downloads"/,
  );
  assert.match(html, /dialog\.nap-open/);
  // The viewer script still runs without the bar: it is what opens links.
  assert.ok(scriptSrcs(html).some((src) => src.startsWith("/_nap/viewer.js")));
});

test("the viewer opens only https links without credentials that a sealed nap asks for", async () => {
  const { napOpenUrl, serveViewerScript } = await import("../src/lib/nap-toolbar.ts");
  assert.equal(
    napOpenUrl("https://reports.example.org/q?year=2026#top")?.href,
    "https://reports.example.org/q?year=2026#top",
  );
  assert.equal(napOpenUrl("https://xn--80ak6aa92e.com/")?.hostname, "xn--80ak6aa92e.com");
  for (const bad of [
    "http://example.org/",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "https://user:pass@example.org/",
    "https://user@example.org/",
    "blob:https://nap.test/abc",
    "/relative",
    "https://",
    `https://example.org/${"a".repeat(2048)}`,
    42,
    null,
    { href: "https://example.org/" },
  ]) {
    assert.equal(napOpenUrl(bad), null, String(bad).slice(0, 60));
  }
  // The viewer script carries the same function, and runs as plain JavaScript.
  const source = await serveViewerScript().text();
  assert.ok(source.includes("const openUrl = function"));
  assert.doesNotThrow(() => new Function(source));
});
