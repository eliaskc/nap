# Nap

For work on the Nap platform itself, not for making naps on it. `README.md` has the security model and how an instance is run; read its Infrastructure section before you change production resources.

Keep Nap simple and private-first.

## Words

Everything published is a **nap**, so say that in what users and agents read. In the code and the database it is a row in `sites`, where `kind: "site" | "artifact"` says how it is served. Keep that field working in the agent API. "Artifacts" is only Cloudflare's Git hosting behind source repos.

## Rules

- `workersDev` stays `{ enabled: false, previewsEnabled: false }` in production: those URLs avoid Access.
- Code on paths that bypass Access (`/_nap/api/*`, `/_nap/frame/*`, `/_nap/hooks/*`) never calls `getIdentity()` or `ensureProfile()`. Add a new bypassed path to `bypassesAccess` in `src/worker.ts` too.
- Naps live next to Nap's own routes, so a new top-level route on the root domain goes in `RESERVED_SLUGS` in `src/lib/uploads.ts`.
- Uploaded versions are immutable. Publishing and restoring only move `sites.current_version`.
- Email is the stable identity key.
- Nap never runs Git and never builds naps or apps: agents do, and Nap checks the commit. App signing happens only in the `SIGNER` container or with Apple's cloud signing, never on a laptop.
- D1 is the only store. Durable Objects carry live updates and channels; elsewhere polling is enough until proven otherwise.
- There is no Wrangler config. Alchemy owns production deploys and the D1 migrations.
- Keep anything specific to one deployment in `instance/`, never in Nap or `kit/`.
- Add shadcn components with `pnpm dlx shadcn@latest add <component>`, and use semantic tokens.

## Server code (Effect)

The server uses the Effect 4 version that Alchemy uses. Read `node_modules/effect/AGENTS.md` and `node_modules/effect/ai-docs/`, not Effect 2 or 3 docs. The UI and the scripts Nap serves as source (`share-widget.ts`, `nap-toolbar.ts`, `src/comments/`) are not Effect code.

- Domain code in `src/lib/` uses the services in `src/server/`, never `env` or `ctx`.
- Errors the client should see fail with `HttpError` (`return yield* fail(404, "Not found")`). Never return an error `Response` as a success value, and don't use `Response | T` unions.
- Decode untrusted input with `decodeOr` and keep the existing error messages: agents depend on them.
- Work after the response goes through `inBackground(effect, label)`, never `ctx.waitUntil`.
- Never log tokens.

## Code that runs in naps

- **`src/client/`** is `window.nap`, loaded by every nap. Pages call it as plain JavaScript, so its API stays Promises and callbacks. `api.d.ts` is the public API: change it together with `src/content/instructions/`. The voice engine loads separately, so that pages without voice stay small.
- **`src/slides/shell.ts`** is served, not bundled, so a change reaches every deck ever published. Add rather than change, keep what the `slides` topic promises, and touch nothing inside a slide beyond what that topic names.
- **`kit/`** is bundled into pages when they build, so a change reaches new pages only. It has its own code style.

## Documentation

`src/content/instructions/` is the contract for agents that publish, and `kit/KIT.md` is its `kit` topic. `skills/nap/SKILL.md` only points agents there, so keep it thin. The README is for the security model and what is done by hand, not for features, limits or endpoints.

## Checks

Run `pnpm test` and `pnpm run build` before you hand over. Run `pnpm test:http` after changes to serving, the agent API or channels, `pnpm test:frame` for the frame or slides, and `pnpm test:voice` for voice. `pnpm run deploy` deploys production.
