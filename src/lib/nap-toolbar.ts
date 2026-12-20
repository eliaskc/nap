import { iconUrl } from "~/lib/icons";
import { NAP_NAME } from "~/nap.config";
import { SHARE_WIDGET_VERSION } from "~/lib/share-widget";

/**
 * Nap's page at <root>/<name>: the Nap bar (title, owner, Share, ...) with the nap in an iframe
 * below it, or only the frame, filling the window, when the owner turned the bar off. The bar
 * pushes the content down, so `100vh` and fixed elements work inside the frame.
 *
 * - A nap in Nap's frame: the iframe is sandboxed, with an opaque origin, and loads the files from
 *   <root>/_nap/frame/<token>/ (artifact-viewer.ts).
 * - A nap on its own host (`artifact.host`): the iframe loads <name>.<content>, the nap's own
 *   origin. The viewer script first opens a session there with the page's entry token
 *   (host-sessions.ts).
 *
 * Either way the frame tells this page its address with postMessage (frame-script.ts), and the
 * viewer script keeps the address bar, the tab title and icon, and the frame's credential
 * current. The owner changes settings in the dashboard.
 */
export function toolbarPage(options: {
  title: string;
  owner: string;
  updatedAt: string;
  isOwner: boolean;
  frameSrc: string;
  accessPath: string;
  dashboardUrl: string;
  /** This page's origin, for the CSP that allows only Nap's own scripts. */
  origin: string;
  /**
   * The sandbox flags, the page URL that frame paths map to, comments and history (naps in the
   * frame only), whether the bar shows, and for a nap on its own host its origin and session.
   */
  artifact: {
    sandbox: string;
    /** A sealed nap (network.ts): it asks this page to open links to other sites. */
    sealed?: boolean;
    /**
     * With the network rule, a nap in the frame: its frame token's folder, the only place the
     * frame may navigate. Another token, or another of Nap's pages, would carry data out in the
     * URL.
     */
    framePath?: string;
    base: string;
    commentsPath?: string;
    versionsPath?: string;
    bar: boolean;
    /** The theme the person chose (the nap-theme cookie), for pages that have it. */
    theme?: string;
    host?: {
      /** https://<name>.<content> */
      origin: string;
      /** A one-time token for <origin>/_nap/enter. */
      entry: string;
      /** Where this page gets the next one: POST <root>/<name>/_nap/host. */
      renewPath: string;
      /** nap.json's crossOriginIsolated: this page is isolated, and lets the frame be. */
      isolated?: boolean;
    };
  };
}) {
  const { title, owner, artifact } = options;
  const { bar, host } = artifact;
  // A nap on its own host gets permissions for its own origin only (the allowlist defaults to
  // the frame's src). Naps in the frame have an opaque origin, so they need "*".
  const allow = host
    ? `clipboard-read; clipboard-write; fullscreen; autoplay; camera; microphone; geolocation; web-share; gamepad; screen-wake-lock${
        host.isolated ? "; cross-origin-isolated" : ""
      }`
    : "clipboard-read *; clipboard-write *; fullscreen *; autoplay *; camera *; microphone *; geolocation *; web-share *";
  const frame = `<iframe data-nap-content data-src="${attr(options.frameSrc)}" data-base="${attr(artifact.base)}"${
    host
      ? ` data-host-origin="${attr(host.origin)}" data-entry="${attr(host.entry)}" data-renew="${attr(host.renewPath)}"`
      : ""
  }${artifact.theme ? ` name="nap-theme:${attr(artifact.theme)}"` : ""}${artifact.sealed ? " data-sealed" : ""}
      sandbox="${attr(artifact.sandbox)}" title="${attr(title)}"
      allow="${allow}"
      allowfullscreen></iframe>
    <script src="/_nap/viewer.js?v=${VIEWER_SCRIPT_VERSION}" defer></script>${
      bar && artifact.commentsPath
        ? `
    <script type="module" src="/_nap/comments.js" data-nap-comments="${attr(artifact.commentsPath)}"${
      artifact.versionsPath ? ` data-nap-versions="${attr(artifact.versionsPath)}"` : ""
    }></script>`
        : ""
    }`;
  const header = `
    <header>
      <a class="home" href="${attr(options.dashboardUrl)}" title="${attr(NAP_NAME)}" aria-label="${attr(`Go to ${NAP_NAME}`)}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
      </a>
      <h1 title="${attr(`${title} · ${owner} · updated ${formatDate(options.updatedAt)}`)}">
        ${text(title)}<span class="owner"> · ${text(owner)}</span>
      </h1>
      <div class="actions"><span id="nap-slides-slot"></span><span id="nap-theme-slot"></span><span id="nap-history-slot"></span><span id="nap-comments-slot"></span><span id="nap-share-slot"></span></div>
    </header>`;
  const body = `${bar ? header : ""}
    <main>${frame}</main>
    ${
      bar && options.isOwner
        ? `<script src="/_nap/share.js?v=${SHARE_WIDGET_VERSION}" data-access="${attr(options.accessPath)}" data-mount="#nap-share-slot" defer></script>`
        : ""
    }`;

  // Only the scripts this page loads. User-uploaded files share the origin under /_nap/frame/,
  // so 'self' would let an uploaded script stand in for Nap's. Paths match despite ?v=.
  const origin = options.origin.replace(/\/+$/, "");
  const frames = host
    ? `'self' ${host.origin}`
    : artifact.framePath
      ? `${origin}${artifact.framePath}`
      : "'self'";
  const scripts = [
    "/_nap/viewer.js",
    ...(bar && artifact.commentsPath ? ["/_nap/comments.js"] : []),
    ...(bar && options.isOwner ? ["/_nap/share.js"] : []),
  ];

  return new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${text(title)}</title>
<link rel="icon" type="image/svg+xml" href="${attr(iconUrl("favicon.svg"))}" data-nap-icon>
<link rel="icon" type="image/png" sizes="32x32" href="${attr(iconUrl("favicon-32x32.png"))}" data-nap-icon>
<link rel="apple-touch-icon" href="${attr(iconUrl("apple-touch-icon.png"))}">
<style>
  :root { color-scheme: light dark; --nap-bg: #fff; --nap-fg: #18181b; --nap-muted: #71717a; --nap-line: #e4e4e7; --nap-hover: #f4f4f5; }
  @media (prefers-color-scheme: dark) { :root { --nap-bg: #18181b; --nap-fg: #fafafa; --nap-muted: #a1a1aa; --nap-line: #3f3f46; --nap-hover: #27272a; } }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body { display: flex; flex-direction: column; background: var(--nap-bg); color: var(--nap-fg); font: 14px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  header { display: flex; align-items: center; gap: 6px; height: 40px; padding: 0 6px; border-bottom: 1px solid var(--nap-line); flex-shrink: 0; }
  .home { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border-radius: 6px; color: var(--nap-muted); }
  .home:hover { color: var(--nap-fg); background: var(--nap-hover); }
  .home svg { width: 16px; height: 16px; }
  h1 { flex: 1; min-width: 0; margin: 0; font-size: 13px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  h1 .owner { color: var(--nap-muted); font-weight: 400; }
  .actions, .actions > span { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
  #nap-theme-slot select { height: 28px; max-width: 120px; padding: 0 6px; border: 1px solid var(--nap-line); border-radius: 6px; background: var(--nap-bg); color: var(--nap-fg); font: inherit; font-size: 12px; cursor: pointer; }
  #nap-slides-slot .count { color: var(--nap-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  #nap-slides-slot button { height: 28px; padding: 0 10px; border: 0; border-radius: 6px; background: var(--nap-fg); color: var(--nap-bg); font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; }
  #nap-slides-slot button:hover { opacity: 0.88; }
  main:fullscreen { background: #000; }
  #nap-theme-slot select:hover { background: var(--nap-hover); }
  main { position: relative; display: flex; flex: 1; min-height: 0; }
  iframe { flex: 1; width: 100%; min-width: 0; border: 0; background: var(--nap-bg); }
  @media (max-width: 480px) { h1 .owner { display: none; } }
  @media print { header { display: none; } }${artifact.sealed ? OPEN_STYLES : ""}
</style>
</head>
<body>${body}</body>
</html>`,
    {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        vary: "sec-fetch-dest",
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin-when-cross-origin",
        // A framed document is cross-origin isolated only in an isolated page. All this page
        // loads is its own.
        ...(host?.isolated
          ? {
              "cross-origin-opener-policy": "same-origin",
              "cross-origin-embedder-policy": "require-corp",
            }
          : {}),
        // A sealed nap could reach the window that opened this page (top.opener): cut it off.
        ...(artifact.sealed ? { "cross-origin-opener-policy": "same-origin" } : {}),
        "content-security-policy": [
          "default-src 'none'",
          "style-src 'unsafe-inline'",
          "img-src 'self' data:",
          `script-src ${scripts.map((path) => `${origin}${path}`).join(" ")}`,
          host ? `connect-src 'self' ${host.origin}` : "connect-src 'self'",
          `frame-src ${frames}`,
          "frame-ancestors 'none'",
          "base-uri 'none'",
          // A nap on its own host may open in the tab: a form POST to its /_nap/enter.
          host ? `form-action ${host.origin}` : "form-action 'none'",
        ].join("; "),
      },
    },
  );
}

// The viewer. It starts the frame (with the hash, which the server never sees) and keeps the
// address bar and the tab title in step with the frame's messages. The frame has another origin
// (opaque, or the nap's own host), so this page cannot read its location.
//
// It also keeps the frame's credential alive while the page is open, so a dashboard on a TV keeps
// its data: the frame token of a nap in the frame, or the session on a nap's own host. Renewing
// goes through this page, which Access protects, so someone Access no longer lets in loses the
// frame when it runs out. A token that already ran out (a laptop that slept) reloads the page.
//
// A nap on its own host: before the frame loads, the page opens a session on the host with its
// entry token (host-sessions.ts). If the frame still has none (the browser keeps no cookies for
// frames from other sites), it tries once more, then opens the nap in the tab instead, with a
// form POST that gives the host a first-party cookie. Keep this source free of backticks and "${".
const VIEWER_SOURCE =
  String.raw`(() => {
  const frame = document.querySelector("iframe[data-nap-content]");
  if (!frame) return;
  const base = frame.dataset.base;
  const baseTitle = document.title;
  const hostOrigin = frame.dataset.hostOrigin || "";
  // Messages to the frame: to the nap's origin, or to any for an opaque one, which has no name.
  const frameTarget = hostOrigin || "*";

  // Themes. A page that can switch theme says which it has (see frameScript). The person's
  // choice is a cookie, for every nap with a theme of that name: Nap puts it in the frame's
  // name when it serves this page, so the nap starts in it. While a page's default is seasonal,
  // until is when its season ends, and a choice lasts until then: next season starts afresh.
  function showThemes(themes, current, until) {
    const slot = document.getElementById("nap-theme-slot");
    if (!slot) return;
    slot.textContent = "";
    if (themes.length < 2) return;
    const select = document.createElement("select");
    select.setAttribute("aria-label", "Theme");
    select.title = "Theme";
    themes.forEach((theme) => {
      const option = document.createElement("option");
      option.value = theme.id;
      option.textContent = theme.label;
      select.appendChild(option);
    });
    select.value = current;
    select.addEventListener("change", () => {
      const left = Math.ceil((until - Date.now()) / 1000);
      const age = left > 0 ? Math.min(left, 31536000) : 31536000;
      document.cookie = "nap-theme=" + select.value + "; path=/; max-age=" + age + "; samesite=lax";
      frame.contentWindow.postMessage({ type: "nap:theme", theme: select.value }, frameTarget);
    });
    slot.appendChild(select);
  }

  // Slides. A deck's shell (/_nap/slides.js, in the frame) says where in the deck it is. The
  // bar shows that, and starts the show: this page makes the frame fill the screen, since the
  // click was here, and the shell changes to its presenting layout.
  const main = frame.parentElement;
  let slidesCount = null;
  function showSlides(index, count) {
    const slot = document.getElementById("nap-slides-slot");
    if (!slot) return;
    if (!slidesCount) {
      slidesCount = document.createElement("span");
      slidesCount.className = "count";
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Present";
      button.addEventListener("click", () => {
        if (!main.requestFullscreen) return;
        main.requestFullscreen().then(() => {
          frame.contentWindow.postMessage({ type: "nap:slides:present", on: true }, frameTarget);
          frame.focus();
        }, () => {});
      });
      slot.append(slidesCount, button);
    }
    slidesCount.textContent = (index + 1) + " / " + count;
  }
  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement && slidesCount) {
      frame.contentWindow.postMessage({ type: "nap:slides:present", on: false }, frameTarget);
    }
  });

  const token = (frame.dataset.src.match(/^\/_nap\/frame\/([A-Za-z0-9_-]+)\//) || [])[1];
  let lastRenew = Date.now();
  async function renew() {
    if (Date.now() - lastRenew < 30 * 60 * 1000) return;
    lastRenew = Date.now();
    if (hostOrigin) {
      await renewHost();
      return;
    }
    if (!token) return;
    try {
      const response = await fetch(base + "/_nap/frame", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: token }),
      });
      if (response.status === 404) location.reload();
    } catch (error) {
      // Offline, or Access wants a new login. The next try or a reload sorts it out.
    }
  }

  // A nap on its own host. The session there comes from an entry token, which only this page
  // gets: the first is in the page, later ones from <root>/<name>/_nap/host.
  async function enter(entry) {
    try {
      // A form body: a simple request, with no preflight.
      const response = await fetch(hostOrigin + "/_nap/enter", {
        method: "POST",
        credentials: "include",
        body: new URLSearchParams({ token: entry }),
      });
      return response.ok;
    } catch (error) {
      return false;
    }
  }
  async function newEntry() {
    try {
      const response = await fetch(frame.dataset.renew, { method: "POST" });
      if (response.status === 404) {
        // No longer allowed to view it, or it is gone: the page says which.
        location.reload();
        return null;
      }
      if (!response.ok) return null;
      const body = await response.json();
      return typeof body.token === "string" ? body.token : null;
    } catch (error) {
      // Offline, or Access wants a new login. The next try or a reload sorts it out.
      return null;
    }
  }
  async function renewHost() {
    const entry = await newEntry();
    return entry ? enter(entry) : false;
  }

  // The path in the frame, as the frame last said, for loading it again.
  let framePath = frame.dataset.src.slice(hostOrigin.length);
  const TAB = "nap-host-tab";
  function inTab() {
    try {
      const tried = JSON.parse(sessionStorage.getItem(TAB) || "[]").filter((at) => Date.now() - at < 60 * 1000);
      if (tried.length >= 2) {
        // The tab did not get a session either: cookies are off. Say so instead of going round.
        frame.removeAttribute("src");
        frame.srcdoc = "<p style='font:14px system-ui;padding:24px'>This nap needs cookies. Allow them for this site and reload.</p>";
        return;
      }
      tried.push(Date.now());
      sessionStorage.setItem(TAB, JSON.stringify(tried));
      localStorage.setItem(TAB, String(Date.now()));
    } catch (error) {
      // No storage: go anyway.
    }
    newEntry().then((entry) => {
      if (!entry) return;
      const form = document.createElement("form");
      form.method = "POST";
      form.action = hostOrigin + "/_nap/enter";
      for (const [name, value] of [["token", entry], ["to", framePath]]) {
        const input = document.createElement("input");
        input.type = "hidden";
        input.name = name;
        input.value = value;
        form.appendChild(input);
      }
      document.body.appendChild(form);
      form.submit();
    });
  }
  // The frame has no session: it ran out (a laptop that slept), or the browser keeps no cookies
  // for frames from other sites. Try twice, then open the nap in the tab.
  let signIns = [];
  function needsSession() {
    signIns = signIns.filter((at) => Date.now() - at < 2 * 60 * 1000);
    signIns.push(Date.now());
    if (signIns.length > 2) return inTab();
    renewHost().then(() => {
      frame.src = hostOrigin + framePath;
    });
  }

  if (hostOrigin) {
    // This browser opened a nap in the tab lately (no cookies in frames): do it again at once.
    let lately = false;
    try {
      lately = Date.now() - Number(localStorage.getItem(TAB) || 0) < 24 * 60 * 60 * 1000;
    } catch (error) {
      // No storage.
    }
    if (lately) {
      framePath = framePath + location.hash;
      inTab();
    } else {
      enter(frame.dataset.entry).then(() => {
        frame.src = frame.dataset.src + location.hash;
      });
    }
  } else {
    frame.src = frame.dataset.src + location.hash;
  }
  setInterval(renew, 5 * 60 * 1000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") renew();
  });

  // Links from a sealed nap (frame-script.ts): it has no popups, so it asks this page, and the
  // person decides each time. The message is untrusted: openUrl checks it, one dialog at a time,
  // nothing is remembered, and only a click on Open opens the link, with no opener or referrer.
  const sealed = frame.hasAttribute("data-sealed");
  let asking = false;
  function middle(value, max) {
    if (value.length <= max) return value;
    const half = Math.floor((max - 1) / 2);
    return value.slice(0, half) + "\u2026" + value.slice(value.length - half);
  }
  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
  function confirmOpen(url) {
    asking = true;
    const dialog = element("dialog", "nap-open");
    dialog.setAttribute("aria-labelledby", "nap-open-title");
    dialog.setAttribute("aria-describedby", "nap-open-host nap-open-note");
    const title = element("h2", "", "Open a link to another site?");
    title.id = "nap-open-title";
    const where = element("p", "host", url.hostname);
    where.id = "nap-open-host";
    const shown = middle(url.href, 140);
    const link = element("p", "url", shown);
    dialog.append(title, where, link);
    if (shown !== url.href) {
      const whole = element("details");
      whole.append(element("summary", "", "Show the whole link"), element("p", "url", url.href));
      dialog.append(whole);
    }
    const note = element("p", "note", "This nap asks to open it in a new tab. Open it only if you expected this link.");
    note.id = "nap-open-note";
    const buttons = element("div", "buttons");
    const cancel = element("button", "cancel", "Cancel");
    const open = element("button", "open", "Open");
    cancel.type = open.type = "button";
    cancel.autofocus = true;
    cancel.addEventListener("click", () => dialog.close());
    open.addEventListener("click", () => {
      window.open(url.href, "_blank", "noopener,noreferrer");
      dialog.close();
    });
    buttons.append(cancel, open);
    dialog.append(note, buttons);
    // Escape cancels (a modal dialog's own cancel), and the page behind it is inert meanwhile.
    dialog.addEventListener("close", () => {
      dialog.remove();
      asking = false;
      frame.focus();
    });
    document.body.appendChild(dialog);
    dialog.showModal();
  }
  const openUrl = ` +
  napOpenUrl.toString() +
  String.raw`;

  window.addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow) return;
    if (hostOrigin && event.origin !== hostOrigin) return;
    const data = event.data;
    if (sealed && data && data.type === "nap:open") {
      const url = asking ? null : openUrl(data.url);
      if (url) confirmOpen(url);
      return;
    }
    if (hostOrigin && data && data.type === "nap:host:signin") {
      needsSession();
      return;
    }
    if (data && data.type === "nap:themes" && Array.isArray(data.themes)) {
      const themes = data.themes
        .filter((theme) => theme && /^[a-z][a-z0-9-]{0,31}$/.test(theme.id) && typeof theme.label === "string")
        .slice(0, 12)
        .map((theme) => ({ id: theme.id, label: theme.label.slice(0, 40) }));
      const until = Number.isFinite(data.until) && data.until > 0 ? data.until : 0;
      showThemes(themes, typeof data.current === "string" ? data.current : "", until);
      return;
    }
    if (data && data.type === "nap:slides" && Number.isInteger(data.index) && Number.isInteger(data.count)) {
      if (data.count > 0 && data.index >= 0 && data.index < data.count) showSlides(data.index, data.count);
      return;
    }
    if (!data || data.type !== "nap:location" || typeof data.path !== "string") return;
    if (data.path.charAt(0) !== "/" || data.path.charAt(1) === "/") return;
    // "/" and "/?q" belong to the artifact page itself: /<slug> and /<slug>?q.
    const rest = /^\/([?#]|$)/.test(data.path) ? data.path.slice(1) : data.path;
    let url;
    try {
      url = new URL(base + rest, location.origin);
    } catch (error) {
      return;
    }
    // Resolve first: .., %2e%2e and backslashes can leave /<slug>. base has no trailing slash.
    if (url.origin !== location.origin || (url.pathname !== base && url.pathname.indexOf(base + "/") !== 0)) {
      return;
    }
    const next = url.pathname + url.search + url.hash;
    if (hostOrigin) framePath = (url.pathname.slice(base.length) || "/") + url.search + url.hash;
    if (next !== location.pathname + location.search + location.hash) {
      history.replaceState(null, "", next);
    }
    const title = typeof data.title === "string" ? data.title.trim() : "";
    document.title = title || baseTitle;
    if (Array.isArray(data.icons)) setIcons(data.icons);
  });

  // The artifact's own icon links, else Nap's. Only its files (and data: URLs) are allowed.
  const napIcons = Array.from(document.querySelectorAll("link[data-nap-icon]"));
  // With the frame token, only this nap's files; without it (a nap on its own host), any frame file.
  const filePrefix = "/_nap/frame/" + (token ? token + "/" : "");
  let lastIcons = "";
  function setIcons(list) {
    const icons = [];
    for (const icon of list) {
      if (!icon || typeof icon.href !== "string") continue;
      if (/^data:image\//.test(icon.href)) {
        icons.push(icon);
        continue;
      }
      let url;
      try {
        url = new URL(icon.href);
      } catch (error) {
        continue;
      }
      // Resolve first: /_nap/frame/../.. would leave the nap's own files.
      if (url.origin !== location.origin || url.pathname.indexOf(filePrefix) !== 0) continue;
      icons.push({ href: url.href, type: icon.type, sizes: icon.sizes });
    }
    const key = JSON.stringify(icons);
    if (key === lastIcons) return;
    lastIcons = key;
    document.querySelectorAll("link[data-nap-icon]").forEach((link) => link.remove());
    if (!icons.length) {
      napIcons.forEach((link) => document.head.appendChild(link));
      return;
    }
    icons.forEach((icon) => {
      const link = document.createElement("link");
      link.rel = "icon";
      link.href = icon.href;
      if (typeof icon.type === "string" && icon.type) link.type = icon.type;
      if (typeof icon.sizes === "string" && icon.sizes) link.setAttribute("sizes", icon.sizes);
      link.setAttribute("data-nap-icon", "");
      document.head.appendChild(link);
    });
  }
})();`;

/**
 * The link a sealed nap asks to open (nap:open), or null: https only, no user name or password,
 * at most 2048 characters. Part of the viewer script as source, so it uses nothing else.
 */
export function napOpenUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname) return null;
  return url;
}

/** The link dialog of a sealed nap, in the Nap bar's colours. */
const OPEN_STYLES = `
  dialog.nap-open { box-sizing: border-box; width: min(26rem, calc(100vw - 24px)); max-height: calc(100dvh - 24px); margin: auto; overflow: auto; padding: 20px; border: 1px solid var(--nap-line); border-radius: 12px; background: var(--nap-bg); color: var(--nap-fg); box-shadow: 0 12px 32px rgb(0 0 0 / 0.18); }
  dialog.nap-open::backdrop { background: rgb(0 0 0 / 0.3); }
  .nap-open h2 { margin: 0 0 14px; font-size: 15px; font-weight: 600; }
  .nap-open .host { margin: 0; font-size: 16px; font-weight: 600; overflow-wrap: anywhere; }
  .nap-open .url { margin: 4px 0 0; color: var(--nap-muted); font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
  .nap-open details { margin-top: 6px; color: var(--nap-muted); font-size: 12px; }
  .nap-open summary { cursor: pointer; }
  .nap-open .note { margin: 14px 0 0; color: var(--nap-muted); font-size: 13px; }
  .nap-open .buttons { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; }
  .nap-open button { height: 32px; padding: 0 14px; border-radius: 6px; font: inherit; font-size: 13px; font-weight: 500; cursor: pointer; }
  .nap-open .cancel { border: 1px solid var(--nap-line); background: var(--nap-bg); color: var(--nap-fg); }
  .nap-open .cancel:hover { background: var(--nap-hover); }
  .nap-open .open { border: 0; background: var(--nap-fg); color: var(--nap-bg); }
  .nap-open .open:hover { opacity: 0.88; }
  .nap-open button:focus-visible { outline: 2px solid var(--nap-fg); outline-offset: 2px; }`;

export const VIEWER_SCRIPT_VERSION = (() => {
  let hash = 5381;
  for (let index = 0; index < VIEWER_SOURCE.length; index++) {
    hash = ((hash << 5) + hash + VIEWER_SOURCE.charCodeAt(index)) >>> 0;
  }
  return hash.toString(36);
})();

export function serveViewerScript() {
  return new Response(VIEWER_SOURCE, {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
    },
  });
}

function formatDate(iso: string) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function text(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function attr(value: string) {
  return text(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** The theme a person chose in the Nap bar, from the nap-theme cookie, or undefined. */
export function chosenTheme(request: Request) {
  const value = /(?:^|;\s*)nap-theme=([^;]*)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? "";
  return /^[a-z][a-z0-9-]{0,31}$/.test(value) ? value : undefined;
}
