# Nap

A private host for the things you and your agents make, for a small group of
people. Everything published is a nap: you upload built files, and a nap
can also keep its source in a Git repo on Nap, so agents can change it later.

- **Dashboard:** `<root domain>`
- **Naps:** `<root domain>/<name>`, in a sandboxed frame, or framed from a host
  of their own, `<name>.<content domain>`, where the content domain is the
  root domain unless the instance sets a separate one
- **Local:** `/<name>` and `/s/<name>/`

The app uses TanStack Start, React, Tailwind CSS v4, and shadcn/ui with Base
UI. A Cloudflare Worker serves it. Private R2 stores the naps' files, and D1
stores the metadata and collections. Cloudflare Access protects the dashboard
and the naps.

This README covers the architecture, the security model, and operations. For
UI behaviour, limits, and endpoint details, read the code.

In `instance/config.ts`, `sleep: {}` stops serving naps after 30 days without use.
Any viewer can wake one. Set `sleep: { days: 60, wake: "editors" }` to change the
interval and limit waking to owners and editors. Omit `sleep` or set `days: 0`
to disable it. Publishing or restoring a version wakes a nap. Nothing is deleted.

## Development

Use pnpm, Bun for Alchemy, and Node 24+ for the tests.

```sh
pnpm install
pnpm infra:login     # Configure the local Alchemy profile named nap
pnpm dev             # Fully local stage: D1, R2, and Durable Objects in workerd, no login
pnpm dev:remote      # Personal stage on Cloudflare (needs pnpm infra:login)
pnpm run build       # Bundle and type-check app and infrastructure
pnpm test
pnpm test:http       # HTTP checks against a new local stage, no login
pnpm test:voice      # Two Chrome pages in a voice call on a new local stage
pnpm test:sources    # Source repos against real Artifacts (test namespace; nap profile)
```

Stages named `local*` keep their Alchemy state in `.alchemy/` and run every
resource in workerd, so they need no Cloudflare credentials. Their `SOURCES`
binding is remote, because Artifacts has no local emulation: it fails
without credentials, and Nap answers source requests with 503. `test:http`
starts a new local stage per run with `alchemy dev` and removes it again.

For `pnpm infra:login`, select the stored Cloudflare API credentials and the
existing GitHub CLI login. Alchemy stores the credentials in your local
profile, outside the repository; you do not need a `.env`. Use a Cloudflare
token that is scoped to the instance's account and zone.
It needs access to Workers, D1, R2, Artifacts, DNS, Access, and the Secrets Store
bindings of the shared state store. Keep credentials out of source control
and logs.

## Run your own Nap

An instance is a domain on Cloudflare plus a private config repository. This
repository holds no instance settings; the config repository holds them, with
the secrets and a deploy workflow that deploys this code with them.

1. **Cloudflare.** Add your domain as a zone. The dashboard is at the root
   domain you choose and naps on their own host at `<name>.<root domain>`, so
   the root domain is the zone apex or one level below it (Universal SSL
   covers one wildcard level). iOS and Android apps need the Workers Paid
   plan, for the signer Container.

   Naps on their own host run their own code unsandboxed, so they can set
   cookies for their parent domain: on `nap.example.com`, for every host of
   `example.com`. To keep them away from it, add a second registrable domain
   as a zone (such as `exampleusercontent.com`), set it as `contentDomain` in
   `config.ts` and its zone as `content` in `production.ts`. Naps on their own
   host then run at `<name>.<content domain>`, and old `<name>.<root domain>`
   links redirect to `<root>/<name>`.

2. **Zero Trust.** Create a team; its domain
   (`https://<team>.cloudflareaccess.com`) is your `accessIssuer`. Under
   Authentication, add the login methods people will use: One-time PIN works
   for any email, and Google or your company's identity provider work too.
   Nap only checks the email: `people` lists emails, and `@example.com` lets
   in everyone at a domain.
3. **API token.** Create one for the deploys with these permissions on your
   account: Workers Scripts, Workers KV Storage, Workers R2 Storage, D1,
   Workers Containers, Workers Observability, Artifacts, Secrets Store,
   Access: Apps and Policies, Access: Organizations, Identity Providers, and
   Groups, and Access: Service Tokens (all Edit), plus Workers Tail and Account
   Settings (Read). On your zone, and on the content domain's zone if it has
   one: Workers Routes and DNS (Edit), Zone and Zone Settings (Read). Workers
   Containers is only needed with apps.
4. **R2 signing token.** Create a user API token with only "Workers R2
   Storage Bucket Item Write" on the bucket `nap-sites` (the bucket can not
   exist yet). Its id is `NAP_R2_ACCESS_KEY_ID`, and the SHA-256 of its value
   is `NAP_R2_SECRET_ACCESS_KEY` (see "R2 signing token" below).
5. **Config repository.** Create a private repository with:
   - `instance/`, copied from `instance.example/`. In `config.ts`, set your
     domain, organisation name, admin, `defaultAccess`, and `apps: null`
     unless you set up apps (step 7). In `production.ts`, set the account id,
     zone id and name, `accessIssuer`, and `people`. Leave `databaseId` empty.
   - `.github/workflows/deploy.yml`, copied from
     `infra/config-repo-deploy.yml`.
   - Secrets `CLOUDFLARE_API_TOKEN`, `NAP_R2_ACCESS_KEY_ID`, and
     `NAP_R2_SECRET_ACCESS_KEY`, and the variable `CLOUDFLARE_ACCOUNT_ID`.
6. **First deploy.** Push, or run `gh workflow run deploy.yml`. Alchemy
   creates its state store, the database, the bucket, DNS, Access, and the
   Worker. Put the `databaseId` from its output in `instance/production.ts`
   and push; from then on, `pnpm plan` checks the live resources against it.
   Open the root domain, sign in, and give your agent
   `https://<root domain>/_nap/api/instructions`, or install the skill in
   `skills/nap`.
7. **Apps (optional).** With an Apple Developer account, make these by hand
   (Nap never creates them): an Apple Distribution certificate, an App Store
   Connect team key with the Admin role, an explicit App ID, an App Store
   profile for it named as `testFlight.profileName`, an app record in App
   Store Connect with that bundle id (`testFlight.appStoreId` is its Apple
   ID), and an internal tester group with access to all builds.

   Set `apps` in `instance/config.ts`. Add the secrets
   `NAP_APPLE_SIGNING_PEM` (the certificate's private key and certificate in
   one PEM) and `NAP_ASC_PRIVATE_KEY` (the `.p8`), and the variables
   `NAP_ASC_KEY_ID` and `NAP_ASC_ISSUER_ID`.

   Cloud signing, instead of a certificate of your own: an Apple team may
   have only a few distribution certificates, and Nap's would take one. Apple
   also keeps a cloud-managed one for every team, which only Xcode can sign
   with. To use it, set `apps.ios.signing` to
   `{ cloud: { repository: "<owner>/<config repository>" } }` and leave out
   `profileName` and `NAP_APPLE_SIGNING_PEM`. Copy
   `infra/config-repo-sign-ios.yml` to `.github/workflows/sign-ios.yml` in
   the config repository: Nap starts it for each build, on a macOS runner.
   Add the secrets `NAP_SIGNING_GITHUB_TOKEN` (a fine-grained GitHub token
   for the config repository with Actions: read and write, which Nap starts
   the workflow with) and `NAP_SIGNING_SECRET` (any long random string, which
   the job shows Nap). The team key needs the Admin role for this too.

   For Android, with a Google Play developer account: create the app in Play
   Console (its package name is `apps.android.packageName`) and set up its
   internal testing track with a testers list; the opt-in link is
   `apps.android.testersUrl`. Make an upload key: an RSA key and a self-signed
   certificate valid for 25 years or more, in one PEM, the secret
   `NAP_ANDROID_UPLOAD_PEM`. Leave Play App Signing on, so Google keeps the
   key that signs what phones install. For uploads, make a Google Cloud
   service account, turn on the Google Play Android Developer API in its
   project, and invite its email in Play Console (Users and permissions) with
   access to the app and permission to release to testing tracks; its JSON key
   is the secret `NAP_PLAY_SERVICE_ACCOUNT`. Play takes the first bundle of a
   new app only by hand: publish once, upload the signed bundle the publish
   script saves in Play Console (Test and release, Internal testing), and roll
   out the release. Nap uploads every build after that.

8. **Voice (optional).** For calls on naps (`nap.voice`), create a TURN key:
   `cf realtime turn keys create --name nap`. Its `uid` is the variable
   `NAP_TURN_KEY_ID` and its `secret` is the secret `NAP_TURN_KEY_API_TOKEN`.
   Without them, calls use STUN only and fail on some networks.
9. **Extensions (optional).** Add APIs of your own to `window.nap`, in
   `instance/extensions/<name>/` (see "Extensions" below). Their secrets go in
   one secret, `NAP_EXTENSION_SECRETS`, as a JSON object.
10. **Notifications (optional).** Set `notifications: true` in
    `instance/config.ts`, and pages and apps can send them (`nap.notify`).
    Browsers get them once the person turns them on with the bell; Nap makes
    the web push keys itself. For the iOS app, create an APNs key in the Apple
    developer account (Keys, Apple Push Notifications service, Sandbox &
    Production, team scoped): the `.p8` is the secret `NAP_APNS_PRIVATE_KEY`
    and its key ID the variable `NAP_APNS_KEY_ID`. For the Android app, add
    Firebase to the Google Cloud project of the Play service account, add an
    Android app with the package name, and copy its values from
    `google-services.json` into `apps.android.firebase`; then give the service
    account the role Firebase Cloud Messaging API Admin.
11. **Access requests (optional).** Someone who opens a nap that is not
    shared with them can ask its owner for it, and the owner answers in one
    click: invite them, share with everyone, or deny. Turn on channels in
    `instance/config.ts`, such as `accessRequests: { channels: ["slack"] }`.
    For Slack, create a Slack app from `infra/slack-app-manifest.yml`, with
    `<root>` replaced by the domain, and install it in the
    workspace: its bot token is the secret `NAP_SLACK_BOT_TOKEN` and its
    signing secret the secret `NAP_SLACK_SIGNING_SECRET`. Owners get a direct
    message from the app; Nap finds them by their email.
    Share notifications use the same app: with
    `shareNotifications: { channels: ["slack"] }`, someone added to a nap's
    people gets a direct message once per nap (not for sharing with
    everyone). They can mute these from the message or on `/settings`, or
    say they would rather get email, which is only counted (`email_wishes`).
12. **Icon (optional).** Nap's icon (`brand/AppIcon.icon`, made in Icon
    Composer) is the icon of the dashboard and of new app launchers. For your
    own, put an Icon Composer icon at `instance/icon/AppIcon.icon` and run
    `node scripts/icons.mjs instance/icon` on a Mac. Commit both the icon and
    the `instance/icon/web/` it writes. An app repo made before keeps its icon
    in `ios/Launcher/Resources/`.

13. **Themes and instructions (optional).** Give the kit your own look and
    tell agents how your team works, in `instance/kit/` and
    `instance/instructions/` (see "The kit" below).

To stay on a release instead of `main`, set the config repository variable
`NAP_REF` to a tag of this repository. To add someone, put their email in
`people` and push. An account that already has Access policies for its people
can use them instead: `accessPolicies` takes their ids, and then Nap makes no
Access policies of its own. To work on Nap against
your instance, check out both repositories side by side and link the folder:
`ln -s ../<config repo>/instance instance`.

## Infrastructure

`alchemy.run.ts` declares the Cloudflare resources: the Worker, storage, DNS,
and Access. Bindings are inferred from the Worker declaration.

This repository knows no instance. Each instance keeps its settings in
`instance/` (copy `instance.example/`; the folder is gitignored):
`instance/config.ts` has the domain, organisation and apps, and
`instance/production.ts` the account, zone, Access, and people. Its Access
application lets in the people listed there, with any login method of the
Zero Trust team. Alchemy keeps its state in the account's state store.

With a separate content domain (`contentDomain`, and `content` in
`production.ts`), Alchemy also manages two proxied records in its zone (the
apex and `*.<content>`) and Worker routes for both. `*.<root>` stays behind
the human application and routed to the Worker, which only redirects there.
The zone itself is not managed.

The naps' hosts (`*.<content>` and the apex, or `*.<root>` without a separate
content domain) have an Access application of their own, `nap-content`, that
lets every request through: people see these naps in a frame on the root,
where Access's cookie and login pages do not work. The Worker checks a session
of its own there instead (Hosts, below).

```sh
pnpm infra:inventory # Read-only inspection; private snapshots in backups/
pnpm plan            # Inspect the proposed changes
pnpm deploy          # Apply infrastructure and application changes
pnpm logs
```

CI here only builds and tests, with `instance.example/`. Each instance has a
private config repository with its `instance/` folder, its secrets, and a
deploy workflow that checks out this repository, adds `instance/`, and runs
`alchemy deploy`. It runs on pushes to the config repository, daily, and on
demand, so a change here reaches an instance by its next run. Cloudflare's native Git build integration must stay disconnected, so
that nothing deploys outside Alchemy.

Rules for production:

- Keep R2 private and both Worker bypass URLs disabled.
- Review every plan for replacements. The live database and bucket must never
  be recreated. Keep database backups private.
- Alchemy owns the production migrations in `migrations/`. Do not apply them
  by hand.

## Naps

Every nap is a row in `sites`. Its name, `sites.slug`, is a random id or one
the owner chose, in one namespace. `kind` says how it is served:

- **In Nap's frame** (`kind = 'artifact'`, the default) at `<root>/<name>`:
  Nap's page, with the nap's code in a sandboxed frame below the Nap bar.
  The bar is a setting (`toolbar`): off, the frame fills the window. The
  nap's code never runs outside the frame. On the dashboard, such a nap shows
  to its owner and the people it invites; one shared with everyone shows to
  others once they have opened it. Old `<root>/artifact/<id>` links redirect
  there permanently.
- **On its own host** (`kind = 'site'`), also at `<root>/<name>`: Nap's page
  frames `<name>.<content>` without a sandbox, so the nap runs on a real
  origin of its own. These naps cannot read each other's data unless one
  allows it (below), and they get lasting browser storage, service workers,
  pointer lock, and root-absolute URLs. `<content>` is the content domain,
  the root domain unless the instance has a separate one (`contentDomain`).
  On the root's registrable domain these naps can set cookies for the whole
  site, the dashboard's and Access's included; a separate content domain
  keeps them on a site of their own. The name is the origin, so a rename
  leaves browser storage behind, and a new nap that takes a deleted nap's name
  gets an origin where browsers may still hold the old nap's storage. In the
  frame, browsers keep that storage for the host below the root only (storage
  partitioning), and Safari clears its localStorage and IndexedDB when it
  quits.

A nap also has a `type`: `page` (the default) or `dashboard`. The type
changes how Nap shows and counts a nap and which instructions agents read;
the agent writes the code for every type, and Nap renders nothing from a spec.
People open a dashboard again and again, or leave it open on a screen that
reloads it, so Nap remembers that someone opened it (for their lists and the
owner's list of visitors) but does not count repeat opens as visits.

Nap keeps three numbers per nap (`src/lib/visits.ts`). **People** is how many
people other than the owner have opened it. **Views** is the sum of their
visits, where opens within 30 minutes count once and a dashboard once per
person; Most popular ranks by views, and the dashboard shows them. **Loads**
(`sites.view_count`) counts every load of the nap's page by anyone, the owner
too, reloads included, and shows how heavily it is used. Only the owner sees
loads, next to people and views in Visitors.

A nap's name is the first path segment on the root domain, next to Nap's own
routes (`/api`, `/connect`, `/_nap`, ...). Those names are reserved
(`RESERVED_SLUGS` in `src/lib/uploads.ts`): no nap may take one, and Nap's
own routes always win. A test fails when a new top-level route is not
reserved. A nap on its own host whose name became reserved must be renamed
before it moves into the frame.

The owner can rename a nap (a chosen name, or back to a random id) and move
it between the frame and its own host. A move keeps the name and only changes
`kind`: `<root>/<name>` frames one host or the other, and `<name>.<content>`
sends tabs to `<root>/<name>`. A rename moves the R2 files and
rows to the new key (`src/lib/rekey.ts`), and the old name stays in
`nap_redirects`. It only redirects, from both `<name>.<content>` and
`<root>/<name>`, and is never shown. A live nap with that name always wins
over a redirect. The agent API still says `kind: "site" | "artifact"`, next
to the clearer `ownHost`.

New naps are private. The owner can invite people or open a nap
to everyone who can sign in; Cloudflare Access is still the outer limit.
Sharing grants view access by default. The owner can make individuals or everyone editors.
The owner and editors can publish new versions and restore
old ones (`requireEditor` in `src/lib/site-access.ts`). Versions are immutable,
so a bad upload is one restore away. Only the owner changes who can view it,
its settings, its URL, or its owner, or deletes it. A transfer goes only to
someone who has used Nap, and the previous owner stays invited.

### Hosts

`src/worker.ts` dispatches by host first (`resolveHost`):

| Host                                      | Serves                                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------ |
| `<root>`                                  | the dashboard, naps in the frame, the agent API, frames, hooks                             |
| `<name>.<content>`                        | that one nap and its own `/_nap/*` endpoints, to its own pages; tabs go to `<root>/<name>` |
| `<name>.<root>` (separate content domain) | only redirects, to `<root>/<name>`                                                         |
| `<content>`, `www.<content>`              | a redirect to the dashboard                                                                |
| `artifacts.<root>`                        | old artifact links, redirected                                                             |
| anything deeper                           | not found                                                                                  |

On the root in production, the Worker checks the JWT Access adds to every
request it lets through (`Cf-Access-Jwt-Assertion`, against the team's
issuer and the audience of the `HumanAccess` application) and takes the
email from it, so a path ever left outside Access cannot be used to claim to
be someone (`src/lib/access-jwt.ts`). Requests without a valid token, or with
one that names no person (a service token), get a 403. The bypassed paths
lose every identity header. Local stages have no Access: there the Worker
trusts the headers, and `x-nap-dev-email` picks who you are. On a nap's host, Access lets everything through and the Worker checks
its own session before anything else (`src/lib/host-sessions.ts`):

1. Nap's page at `<root>/<name>` (behind Access) holds a one-time entry token
   for the person, valid for two minutes.
2. It POSTs the token to `<name>.<content>/_nap/enter` with CORS. Only the
   root's origin may; the token is for that nap only.
3. The host sets `__Host-nap-session`: Secure, HttpOnly, SameSite=None, and
   Partitioned (CHIPS), so browsers keep it in a frame on another site, for
   this host below the root only. Chrome sends no partitioned cookies with a
   service worker's requests, so the same session also goes in an
   unpartitioned `__Host-nap-worker`, which Chrome sends while it allows
   third-party cookies and Safari never keeps. Sessions last 12 hours, and
   the page renews them while it is open.
4. The page loads the frame. Browsers that keep no cookies in it (Safari
   before 26.2) get the nap in the tab instead: a top-level form POST to
   `/_nap/enter`, then the nap's page.

On the host, Access's and the local dev identity headers are dropped, and
every request needs the session. Other pages in the same partition (other
naps, naps in Nap's frame) carry the cookie too, so only the nap's own pages
may use the host: anything but a page load must be same-origin
(`Sec-Fetch-Site`, `Origin`), WebSockets must come from the host's origin,
other pages may not open its `/_nap/*` routes, and every file has
`frame-ancestors 'self' <root>`. A tab that opens the host goes to
`<root>/<name>`.

### Collections

Each nap has JSON document collections in D1 (`src/lib/site-data.ts`), with
a browser client at `/_nap/client.js`. Every write raises the document's
`version` and gives it the site's next change number, `seq`. Conditional
writes compare `version`, so an app can refuse to overwrite an edit it has
not seen. Deletes stay as tombstones, so the changes feed (rows after a
`seq`) also reports them. Read from `seq` 0, the feed leaves tombstones out,
because a page loading a collection from scratch has never seen those
documents. It sends up to 1000 changes a request, so most collections load in
one.

Live updates go through one Durable Object per nap (`src/lib/site-live.ts`),
named by its slug. D1 stays the only store: the Worker commits the write, then
hands the change to the object, which sends it to every page with a socket
open on `/_nap/live`. The object holds nothing but hibernating WebSockets.
The Worker checks access before it opens a socket, and the object checks
again on every send and closes the sockets of people who lost access. The
client polls the changes feed when it connects and, more slowly, while
connected, so a missed message only delays an update.

Files (`nap.files`, `src/lib/site-files.ts`) are what pages and apps upload that is not JSON,
such as photos: R2 objects at `files/<slug>/<id>`, with their type, name, and uploader as the
object's metadata, and no rows in D1. Access is the collections' rule. A file never changes, so
it is served as immutable. A rename copies them with the versions; deleting the nap deletes them.

A nap can let the pages of another nap on its own host use some of its collections, in the
`nap.json` of its live version (`"data": { "allow": { "<other nap>": ["<collection>"] } }`).
Those pages call `/_nap/data/@<nap>/<collection>` on their own host, so the session works as for
their own data; Nap checks that the person can view the nap that owns the data and that its live
manifest allows the calling nap and collection. There is no live socket for another nap's
collections.

### Channels

Channels (`src/lib/site-channel.ts`) are for multiplayer pages: one Durable
Object per nap and channel name, named `<slug>/<channel>`. Pages connect to
`/_nap/channel/<name>`, send messages to each other, and each keep a small
presence state. Nothing is stored: presence lives in each socket's
attachment, so it survives hibernation. The object stamps every message with
the sender from the identity the Worker checked, rate-limits each socket, and
rechecks access at most once a minute while messages flow. Without a server,
pages agree on the longest-connected peer as the host for shared state.

#### Channel servers

With `channelServers: true` (Workers Paid plan; always on local stages), a
site can name its own JavaScript for channels in its live `nap.json`
(`"servers": { "game-*": "server.js" }`), and that code is the channel's
authoritative host instead of a page (`src/lib/channel-server.ts`). The
channel object stays in charge: it keeps the sockets, identity, rate limits,
and access checks, and loads the file from the site's version in R2 into a
Dynamic Worker (Worker Loader), keyed by slug, version, and path. It runs the
code as a Durable Object facet, a child of the channel object with its own
SQLite storage that cannot reach the channel object's. The Dynamic Worker has
no bindings and no network (`globalOutbound: null`): it only hears the joins,
leaves, presence, and `to: "server"` messages the channel object passes it,
one at a time, and answers with the messages to send.

The server starts when the first person joins, with the version live then,
and stops when the last one leaves; a new version takes over in the next
session, and the facet's storage carries over. While it runs, a timer ticks
it at its own rate (up to 30 Hz) or simply keeps the object awake, so the
server keeps its memory; a running server costs Durable Object duration and
one Dynamic Worker request per tick. Errors go to Workers Logs and to the
pages as `error` events. `pnpm test:http` runs it end to end
(`scripts/channel-servers/test-local.mjs`).

Native game servers (an engine's dedicated server over UDP, such as
Counter-Strike's) do not fit this: see `PROJECT.md`.

### Voice

`nap.voice` (in the client script) puts the people on a channel in one audio
call. Each pair of pages connects directly with WebRTC, and the channel only
carries the offers, answers, and candidates between them, so Nap never sees
the audio. Direct connections fail on many mobile and office networks, so
`/_nap/rtc` (`src/lib/site-rtc.ts`) gives people who can view the nap
short-lived Cloudflare TURN credentials, made from the instance's TURN key.
The key stays in the Worker. A connection to every other person keeps calls
to about eight people.

### Browser connections

A nap's code runs in its viewer's browser, as the viewer. With `network` in
`instance/config.ts` (`src/lib/network.ts`), Nap limits where it may send what it
reads: every file of a nap gets a Content Security Policy that allows only Nap's
endpoints for that nap (below its frame token, or its own host), the hosts the
instance allows for every nap (`allow`, such as Google Fonts), and the hosts the
nap's live `nap.json` lists: `{ "network": ["api.example.com", "*.example.org"] }`,
for scripts, styles, fonts, images, media, connections, workers, frames, and forms.
Inline scripts, `eval`, and `blob:`/`data:` stay allowed. `network.naps` gives a named
nap more hosts, only to keep an existing nap working until its next publish lists
them; remove the entry then, and before a name changes hands. Links, popups, WebRTC,
and `nap.fetch` (its own `fetch` list) are not limited. Without `network`, naps are
served as before. A service worker already installed on a nap's own host can serve
earlier responses until it updates.

A **sealed** nap (`"sealed": true` in `nap.json`, or listed in `network.sealed`
until its next publish says so) is the only kind that gets data an extension limits
to a group. It can reach Nap and the instance's `allow` hosts only: not its own
`network` hosts, not `nap.fetch`, not `/_nap/rtc`, and its `data.allow` is ignored.
Its frame has no popups; a link to another site asks the viewer first, in Nap's own
dialog. Chrome also gets `Connection-Allowlist`, which blocks WebRTC and the
connection a blocked navigation would still open; no browser enforces CSP's
`webrtc 'block'` yet. Only naps in the frame can be sealed. A sealed nap can still
write what it reads into its own collections, files, and channels, which everyone
who can view it reads: share a sealed nap only with people who may see its data.

### Fetches

Pages can call public APIs on other origins through `/_nap/fetch`
(`src/lib/site-fetch.ts`), for APIs that send no CORS headers: naps on their own host,
naps in the frame below their frame token. The page lists the hosts in a `nap.json` at the root of its
live version, so each publish decides what it may reach. Nap checks that the person can view
the page, fetches only over https from those hosts (and never
Nap's own), and checks every redirect against the list. Pages choose the method, a small body,
and headers (in `x-nap-fetch-headers`, so they stay apart from the browser's own); Nap sends
nothing of the viewer's: no cookies, no Access headers. A cookie among the page's own headers is
the page's value and is sent, and cookies the other site sets come back in `x-nap-set-cookie`
(a JSON array of `name=value`, never as cookies of the browser, and never on a cached response),
so a page can keep an anonymous session it was handed. Plain GETs are cached at the edge for a
few minutes; anything with a body or the page's own headers is not, since the cache keys on the
URL alone. Responses are size limited and carry a sandbox CSP, because they are served from the
nap's own origin.

The same `nap.json` (`src/lib/site-manifest.ts`, cached per immutable version) can mark a nap
on its own host as a single-page app: with `"spa": true`, a page path that has no file gets the
root `index.html`, so client-side routers work on reloads and deep links, and with
`"crossOriginIsolated": true`, Nap's page (COOP and COEP, and `cross-origin-isolated` delegated
to the frame) and the nap's files (COEP, COOP, and CORP) make the framed nap cross-origin
isolated, for SharedArrayBuffer. Naps in the frame cannot use either.

### Notifications

With `notifications: true`, a page calls `nap.notify({ title, body, open })` (`/_nap/notify`,
`src/lib/notifications.ts`), and an app the same through the agent API with its token. Nap sends
it to everyone else who can view the page, never the sender: to browsers that turned it on
(web push, with a VAPID key pair Nap makes and keeps in `nap_keys`, and payloads encrypted to
each browser) and to phones with the app (APNs on iPhones, with the instance's key; Firebase
Cloud Messaging on Android, as the Google service account). A notification can carry an image
file of its page: every device gets a presigned R2 URL to it that lasts 7 days, since phones and
push services cannot pass Access; on iPhones the launcher's notification service extension
downloads and attaches it. Where they go is
`push_targets`, by email; dead subscriptions and uninstalled apps are dropped when a push
service says so. A tap opens a page on the Nap's own domains only. Each send is logged in
`notifications`, which the per-sender and per-page rate limits count.

### The frame

`src/lib/artifact-viewer.ts` serves `/<name>` behind Access. It shows
the Nap bar (unless the owner turned it off) and an iframe that is sandboxed
without `allow-same-origin`, so the nap runs in an opaque origin. It cannot
read the dashboard or other naps, and the dashboard's same-origin checks
refuse its requests.

The frame cannot depend on the Access cookie. Each viewer load creates a
short-lived frame token (only its hash is stored), and the frame loads its
files and the `/_nap/*` data endpoints from `/_nap/frame/<token>/`. Access
bypasses that path, so the Worker checks the token and the person's current
access on each request. The token is the credential: it appears only in the
frame URL and is not sent in the referrer.

Tokens last 12 hours. While the page is open, the Nap bar renews its token
through `/<slug>/_nap/frame`, which Access protects, so a dashboard
left open on a screen keeps working, and someone Access no longer lets in
loses the frame when the token runs out.

### Extensions

A deployment can add APIs to `window.nap` without changing Nap: each folder in
`instance/extensions/<name>/` becomes `nap.<name>` for pages, an endpoint at
`/_nap/ext/<name>/*`, and an instructions topic. The contract is in
`nap.extension.ts`; the build bundles extensions into the Worker and
`client.js` (`scripts/lib/extensions.ts`). Nap routes requests from sites,
artifact frames, and local dev servers (`src/lib/extensions.ts`), checks that
the person can view the page, and gives the extension only the secrets it
declares from `NAP_EXTENSION_SECRETS`, and a cache of its own in the bucket
(`extension-cache/<name>/`, deleted after a week; the Workers Cache API does not
work behind Access). An extension is server code with the
deployment's secrets, so it is reviewed like Nap's own; pages still hold no
secrets and run no server code. A deployment can also name groups of people in
`instance/extensions/groups.ts`: Nap tells each extension which groups the
viewer is in, so an extension can keep some of what it answers to them (a page's
code runs in its viewer's browser, so the viewer is who gets checked), and does
nothing with groups itself. With the network rule on, only sealed naps hear the
viewer's groups (and `sealed` in the context); others hear none, so the extension
answers "locked", which Nap marks `code: "unsealed"` for the author. Tests next to an extension
(`instance/extensions/*/*.test.mjs`) run with `pnpm test`.

Extensions count what each request did with `context.usage`: how it was answered,
the calls it made to the service behind the extension, and their cost in the
service's unit. Nap keeps the counts per hour and nap in D1 (`extension_usage`,
90 days) and shows them on `/usage` to everyone signed in, so people can see
which naps use up a service's hourly limits. Naps the viewer cannot open show
only who owns them.

### The kit

`kit/` is the project agents start a content page from: React, Tailwind,
shadcn/ui, and components for text, diagrams, charts, and code, in a neutral
theme. Nap serves it, as files, at `/_nap/api/kit` (`node publish.mjs kit

<dir>`), and its guide `kit/KIT.md` as the instructions topic `kit`; nothing
of it lives in an agent skill. Pages bundle the kit when they build, so a
change to it reaches new pages only.

A page built with more than one theme lists them in `<meta
name="nap-themes">`. The script Nap adds to every framed page tells the viewer,
the Nap bar offers the choice, and the choice (the `nap-theme` cookie) reaches
the page in the frame's name, so it starts in that theme, and by message when
it changes. Nap only ever sets `data-theme` on the page's `<html>`, and only to
a theme the page listed.

A deployment changes the kit without changing Nap (`scripts/lib/kit.ts`):

- `instance/kit/<path>` replaces or adds the file at `kit/<path>`. Themes are
  blocks of token values in `src/theme/instance.css`, listed in `theme.json`
  with the default one; their fonts go in `src/assets/fonts/`. Components of
  the deployment's own go anywhere below `src/`. Prefer tokens to replacing a
  component: a replaced file no longer follows Nap's.
- `instance/instructions/<topic>.md` is added to the end of that instructions
  topic, below "On this Nap" (`kit.md` to `KIT.md`), or is a topic of its own
  when Nap has none by that name, listed in the index by its first heading.

### Slides

A deck (type `slides`) is a nap whose page holds one `<section>` per slide
and loads `/_nap/slides.js`, the slides shell (`src/slides/shell.ts`, bundled
with the client by `scripts/lib/client-bundle.ts`). The shell runs in the
deck's own document, in the frame: it moves the sections onto a 1920 × 1080
canvas that it scales, and builds the column of slides, the notes, the show,
steps, transitions and the print layout around them, in a shadow root. The
slides stay in the page's document, so the deck's styles and scripts apply:
most of a slide is plain HTML, and the parts drawn by code are "islands"
(`data-island`), which the shell leaves alone. That split is what will let
people edit slides by hand later: what is HTML can be saved back, an island
cannot.

Unlike the kit, the shell is served, not bundled: a change to it reaches every
deck. So its contract is the `slides` instructions topic, and it must keep
working for decks written against earlier versions. Speaker notes people
write are documents in the nap's collection `slide-notes`. The shell tells the
viewer where in the deck it is (`nap:slides`), and the Nap bar shows it and
starts the show by making the frame fill the screen.
`/_nap/api/slides.js` serves the shell without a sign-in, for the kit's dev
server. `pnpm test:frame` runs a deck, and theme switching, in Chrome against
a local stage.

### Comments

Viewers can select text in an artifact and comment on it. The Nap bar loads
`/_nap/comments.js`, a React and shadcn bundle built from `src/comments`. The
frame loads `comments-frame.js`, which finds the quoted text, draws the
highlights, and reports positions, hovers, and clicks to the bar over
`postMessage`. The bar draws avatar pins in the margin, or a slim tab on the
frame's edge when the artifact has no margin, and popovers whose theme follows
the artifact's background. Comments live in the D1 `comments` table and are
anchored by the quote with some text before and after it, so they survive new
versions while the quote is still there. The API is
`/<slug>/_nap/comments`; the bar polls it every 30 seconds.

Naps in the frame should use relative URLs. Those that need root paths,
client-side routing with real paths, lasting browser storage, or pointer lock
go on their own host.

## Agent publishing

The agent guide is in `src/content/instructions/`. `GET /_nap/api/instructions`
serves its index without a login: enough for the common case, with a list of
topics at `/_nap/api/instructions/<topic>`. Each instance fills in its own
domain, organisation, and default access, and leaves out what it has turned
off. The dashboard's "Copy prompt" copies the index. There is no CLI and no
MCP; an agent needs only `curl`.

`skills/nap/SKILL.md` is the agent skill: it tells agents when to suggest Nap,
how to find the user's Naps (`~/.config/nap/<host>/`, which `login` writes),
and to read that Nap's instructions. Install it from this repository; each Nap
also serves it at `/_nap/api/skill`.

New naps get the instance's `defaultAccess` (`private` or `everyone`) unless
the publisher picks another. Every publish response says who can see the page,
so agents always pass that on with the link.

- **Tokens** (`src/lib/agent-auth.ts`). An agent signs in with a device code,
  like the OAuth device flow, and the user approves it at `/connect`, behind
  Access. D1 stores only hashes. A token acts as its owner, with less power:
  it can publish new naps, update any nap its owner can edit, and choose who
  can view a new nap (up to everyone who can sign in), but it cannot change
  access on an existing nap, rename, or delete them. On a nap someone else
  owns, a token must send the
  live version it read, so an agent cannot overwrite a change it has not
  seen. A token stops
  working when its owner has not used Nap through Access for some time, so
  people that Access removes lose their tokens. People disconnect their
  agents in the dashboard.
- **Comments.** Tokens can read and write comments on naps in the frame
  their owner can view:
  `GET`/`POST /_nap/api/naps/<id>/comments`, `POST …/comments/<cid>/replies`,
  and `PATCH …/comments/<cid>` with `{ "resolved": true }`.
- **Direct uploads.** Uploads through the Worker are held in memory, so they
  stay small. Larger uploads go straight to R2: Nap checks the token (or the
  Access identity, for the dashboard) and the file list, picks the URL and a
  new version id, keeps the file list in R2, and returns presigned PUT URLs
  a page at a time (R2 signs single objects, not folders). Each URL writes
  one object under that new version, with a signed type and size, for an
  hour. A commit checks the files in R2 against the list and moves the live
  pointer, so a URL can never change a live version. `src/content/publish.mjs`, served at
  `/_nap/api/publish.mjs`, does the steps for agents.
- **Claim links.** An agent can upload a draft with its token
  (`/_nap/api/drafts`) instead of publishing. The token's owner, and only
  they, open the claim link behind Access, check the preview, and publish the
  draft. Drafts expire. Uploads without a token were removed: anyone could
  upload one and send the link to someone who can view a nap.

Agents get everything they need from `GET /_nap/api/instructions`.

### Paths without Access

These are the only paths that bypass Access. Each one has its own Access
application in `alchemy.run.ts`, and the Worker checks a credential itself:

| Path                | Access app            | Credential                                                                   |
| ------------------- | --------------------- | ---------------------------------------------------------------------------- |
| `/_nap/api/*`       | `AgentApiAccess`      | agent token                                                                  |
| `/_nap/frame/*`     | `ArtifactFrameAccess` | frame token                                                                  |
| `/_nap/hooks/slack` | `SlackHookAccess`     | Slack's signature; only with Slack access requests or share notifications on |

Code on these paths must never call `getIdentity()` or `ensureProfile()`.
The Worker strips the identity headers there (in production `getIdentity()`
throws without them), and a token must not keep its owner active. A new
bypassed path must also be added to `bypassesAccess` in `src/worker.ts`, or
the JWT check refuses it.

Cloudflare's Security Center reports each of these applications as
"Overprovisioned Access Policies" (a Bypass policy for Everyone). That is
expected; archive the insight.

## Versions

Uploads are immutable versions under `sites/<slug>/versions/<id>/`.
`sites.current_version` points to the live one. Every upload adds a row to
`versions` with its source and parent, whether it comes from the dashboard,
an agent, or a claim (old rows also say GitHub). A restore moves the pointer
and copies nothing.

### R2 signing token

Presigned URLs (direct uploads, and the images of notifications) are signed with the S3
credentials of an R2 API token that has only "Workers R2 Storage Bucket Item Write" on
`nap-sites`. Its access key id
is the token id, and its secret access key is the SHA-256 of the token value.
Deploys read them from the config repository secrets `NAP_R2_ACCESS_KEY_ID` and
`NAP_R2_SECRET_ACCESS_KEY`; a production plan or deploy fails without them. To
rotate, create a new token with the same scope, update both secrets, deploy,
then delete the old token. Other stages have no token, and the dashboard falls
back to uploads through the Worker.

## Source repos

Any nap, in the frame or on its own host, can keep its source in a Cloudflare
Artifacts repo, one per nap, in the namespace bound as `SOURCES`
(`nap-sites` in production). The agent instructions ask for one when a nap
has a real build step or will be worked on for long; plain HTML naps do
without. Nap never runs Git
and never builds anything:

```text
agent → Nap token → short-lived Git token → git clone/push to Artifacts
agent → local build → publish with sourceCommit → Nap checks the commit → R2 + D1
```

- **Tokens.** The agent API mints read or write tokens for one repo that last
  15 minutes. Viewers get read access; owners and editors can push. Only the owner adds a repo to
  an existing nap. A new nap can get its repo with its first direct upload
  (`createSource`), so its first version is built from a commit; the upload
  holds the repo until it is committed, and an expired upload deletes it.
  Nap logs who got a token, never the token. Nobody has a lasting Git
  credential. Clones that `publish.mjs` makes or sets up name it as their Git
  credential helper for the repo, so plain git and jj ask it for a new token
  each time; the token is never stored.
- **Publishing.** `sites.source_repo` names the repo. A new version of such a
  nap must name its commit, which must be the head of `main` and contain the
  live version's commit. Cloudflare Artifacts allows force-pushes, so this
  check, not Git, keeps published work from being dropped. Dashboard uploads
  and claim links are off for these naps. Nap cannot prove that a build came from its
  commit, the same trust as any agent upload.
- **Restores, renames, deletes.** A restore moves the live pointer and leaves
  the repo alone. A rename or a move keeps the repo name. Deleting a nap
  leaves its repo, as it leaves its version files in R2.

Moving a nap's source in: the owner's agent publishes with
`publish.mjs --update <id> --source <dir>`, which creates the repo, pushes
the history, and publishes with the commit. For a folder of another repo it
splits the history out (`git subtree split --prefix=<folder>`), creates the
repo (`publish.mjs source <id> --create`), pushes, and publishes with
`--source-commit`. Sites that were published through GitHub Actions
became ordinary sites in migration 0016 and move in the same way.

## Apps

Native apps. A Nap has one app (`napConfig.apps.app`): an Artifacts repo
(`app-<slug>`, in `SOURCES`) with a folder per platform. Each platform is a
target of the app, with its own builds, build numbers, and live build, and a
launcher that holds every app made for it. The platforms are iOS, SwiftUI
apps in one launcher that people install from TestFlight (`napConfig.apps.ios`),
Android, Compose apps in one launcher that people install from Google Play's
internal testing (`napConfig.apps.android`), and reMarkable, QML apps in one AppLoad launcher for the reMarkable 2 tablet
(`napConfig.apps.remarkable`). Nap never builds apps:

```text
agent → app repo (Artifacts) → ios/: Tuist project → xcodebuild without signing on a Mac
agent → app repo (Artifacts) → android/: Gradle project → unsigned release bundle (.aab)
agent → upload the platform's build with sourceCommit → Nap checks the commit
Nap (iOS) → signer container (rcodesign) → App Store .ipa in R2 → App Store Connect → TestFlight
Nap (Android) → signer container (version code, upload key) → .aab in R2 → Google Play → internal testing
Nap (reMarkable) → the zip as it came, with its SHA-256 → tablet (Nap token) → update itself
```

- **Repo.** `ios/` holds the iOS launcher (`ios/Launcher/`) and one module per
  app (`ios/Apps/<slug>/`); `android/` holds the Android launcher
  (`android/launcher/`), NapKit for Kotlin (`android/napkit/`), and one Gradle
  module per app (`android/apps/<slug>/`); `remarkable/` holds the reMarkable launcher
  (`remarkable/launcher/`, QML and a Go backend) and one folder per app
  (`remarkable/apps/<slug>/`). The template leaves out the platforms a Nap has
  off. Everyone who can sign in can push to the repo and
  publish every platform.
- **Publishing.** A build names its platform and its commit, which must be
  the head of `main` and contain the commit of that platform's live build, as
  with sites. Nap keeps the upload and what it made of it under
  `apps/<app>/builds/<id>/` and moves `app_targets.live_build`. What happens
  between upload and going live is the platform's own step (`PLATFORMS` in
  `src/lib/apps.ts`).
- **Signing.** The `SIGNER` binding is a Cloudflare Container built from
  `containers/signer`. It gets the Apple Distribution key and certificate as an
  environment variable, has no internet access, and signs without a timestamp.
  It checks that the build is an arm64 iOS device build and that the App
  Store profile covers the app record's bundle id. The profile comes from the
  App Store Connect API (team key) and is cached in R2 at `apps/_signing/`.
  For Android it gets the Play upload key and certificate the same way: it
  checks the bundle's package name and that it is a release build, sets its
  version code to the build number, and signs it as jarsigner does
  (`containers/signer/android.py`). Deploys need Docker to build the image.
- **Cloud signing.** With `apps.ios.signing.cloud`, Nap holds no Apple
  certificate. Apple keeps the team's cloud-managed distribution certificate,
  and only Xcode can sign with it, so a macOS job in the config repository
  does (`infra/config-repo-sign-ios.yml`, which runs
  `scripts/apps/cloud-sign.py`). Nap stores the upload, turns on the
  capabilities it asks for, and starts the workflow through GitHub's API;
  the publish answers 202 while the build is `signing`. The job reaches Nap
  at `/_nap/api/signing/builds/<id>` with the deployment's signing secret
  instead of a token: it downloads the unsigned build, exports it with
  `xcodebuild -exportArchive` signed in with the team key (Xcode makes the
  App Store profile), and sends the `.ipa` back. Nap then uploads it to
  TestFlight and makes the build live, and the publish script waits for
  that. A job that fails, or does not report within half an hour, fails the
  build. App extensions are left out of the build.
- **TestFlight.** Each iOS build is uploaded to App Store Connect with the build
  upload API before it goes live. Its build number goes above every build App
  Store Connect has. Apple then processes it for internal testers; Nap asks
  Apple how far it got when someone opens Get the app, at most every few
  seconds per build, and keeps the state on the build. TestFlight builds need
  an app icon and `ITSAppUsesNonExemptEncryption`; the template has both.
- **Google Play.** Each Android build is uploaded to Google Play with the
  Developer API (a service account) and made the release on the internal
  testing track, before it goes live. Its version code goes above every bundle
  Play has. While the app is still a draft in Play Console, Play only takes
  draft releases, which someone rolls out by hand; before its first bundle,
  or without a service account, Nap keeps the signed bundle (`play_state`
  manual) and the publish script downloads it for an upload by hand. Testers
  join from the opt-in link on Get the app; Play Console manages who may.
- **reMarkable.** Nap keeps the zipped AppLoad folder as it was uploaded
  and records its SHA-256 (`app_builds.sha256`). The first install on a
  tablet is over USB from the repo (`remarkable/scripts/install`); the tablet
  needs xovi and AppLoad. After that the launcher signs in with the device
  flow, asks `GET /_nap/api/apps/<app>/targets/remarkable` for the live build
  when it opens, and downloads it from `…/targets/remarkable/builds/<id>/download`
  with its token, checking the SHA-256.
- **Apple's side.** Nap uploads builds, reads the App Store profile, turns
  capabilities on, and adds testers. The App ID, the profile, and the app
  record are made by hand; Nap never creates them. App extensions in the
  launcher (the notification service extension, `PlugIns/*.appex`) are the
  exception: each needs its own App ID (`<bundle id>.<suffix>`) and App Store
  profile, and Nap makes both through the App Store Connect API when they are
  missing, with the app profile's certificates. The signer signs each
  extension with its profile and only the basic entitlements, in the same run
  as the app; an extension without a profile is left out of the build.
- **Capabilities.** An app declares Info.plist usage strings and capabilities
  in its `app.json`; the template writes the capabilities into the launcher's
  Info.plist as `NapCapabilities`, by app. When it signs, Nap reads them (the
  signer's `/inspect`), turns the ones it can on for the App ID through App
  Store Connect, makes a new App Store profile if any was off, and signs with
  the basic entitlements plus those of the granted capabilities.
  `apps.testFlight.capabilities` limits which it turns on. What a build cannot
  have (those needing setup in the developer account, or Apple refused) the
  signer writes into Info.plist as `NapCapabilityWarnings`, and the launcher
  shows them on the app that asked. Nap never turns capabilities off.
- **Get the app.** One sheet on the dashboard, opened from the bar (whose label
  is the person's next step), the nudge above the list, or a link to `/app`.
  It shows each platform's live build with the apps inside it, which the
  publish script reads from each app's `app.json` (`app_builds.contents`).
- **Testers.** Internal testers must be App Store Connect users. From the
  dashboard's Get the app, anyone signed in to Nap gives their Apple Account
  email; Nap invites it to the team with the Marketing role and access to the
  TestFlight app only, and once Apple lists them as a user, adds them to the
  app's internal group (the one named Nap, else the first). Existing users go
  straight into the group. Nap learns that an invite was accepted only by
  asking Apple when the person looks. The team API key needs the Admin role
  for this.
- **Data.** Apps cannot pass Access, so they sign in with the agent device
  flow and use `/_nap/api/naps/<id>/data/*`, `/live`, `/channel/<name>`, and `/rtc`
  with the token. These are the site's own data and channel endpoints under
  the token's identity; like frame requests, they do not count as using
  Nap.
- **Secrets.** `NAP_APPLE_SIGNING_PEM` (or, with cloud signing,
  `NAP_SIGNING_GITHUB_TOKEN` and `NAP_SIGNING_SECRET`), `NAP_ASC_PRIVATE_KEY`,
  `NAP_ANDROID_UPLOAD_PEM`, and `NAP_PLAY_SERVICE_ACCOUNT` are config
  repository secrets; `NAP_ASC_KEY_ID` and `NAP_ASC_ISSUER_ID` are its
  variables. The Cloudflare API token needs Containers edit access.

`pnpm test:apps` runs the whole path against an Artifacts test namespace with
a real Xcode build, the real certificate, and the instance's TestFlight app
(see the script for setup).
