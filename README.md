# Nap

A private host for the things you and your agents make, for a small group of
people. Everything published is a nap: you upload built files, and a nap can
also keep its source in a Git repo on Nap, so agents can change it later.

It is a TanStack Start app on a Cloudflare Worker, with files in R2, metadata
in D1, and Cloudflare Access in front. This README covers running an instance,
the security model, and what must be done by hand. For the rest, read the code
and the agent instructions in `src/content/instructions/`.

## Development

Use pnpm, Bun for Alchemy, and Node 24+ for the tests.

```sh
pnpm install
pnpm dev             # Fully local stage, no login
pnpm infra:login     # Configure the local Alchemy profile named nap
pnpm dev:remote      # Personal stage on Cloudflare (needs pnpm infra:login)
pnpm run build       # Bundle and type-check app and infrastructure
pnpm test
pnpm test:http       # HTTP checks against a new local stage, no login
```

The other `test:*` scripts run voice, the frame and own hosts in Chrome, and
source repos and app builds against real services.

Artifacts has no local emulation, so on a `local*` stage source requests answer
503 unless you have Cloudflare credentials. For `pnpm infra:login`, use a token
scoped to the instance's account and zone; Alchemy keeps it outside the
repository.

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

`alchemy.run.ts` declares the Cloudflare resources. This repository knows no
instance: its settings are in `instance/`, which is gitignored here and lives in
the instance's config repository. That repository's workflow deploys on pushes,
daily, and on demand, so a change here reaches an instance by its next run.

```sh
pnpm infra:inventory # Read-only inspection; private snapshots in backups/
pnpm plan            # Inspect the proposed changes
pnpm run deploy      # Apply infrastructure and application changes
pnpm logs
```

Rules for production:

- Keep R2 private and both Worker bypass URLs (`workers_dev`, `preview_urls`)
  disabled: they avoid Access.
- Review every plan for replacements. The live database and bucket must never
  be recreated. Keep database backups private.
- Alchemy owns the migrations in `migrations/`. Do not apply them by hand.
- Keep Cloudflare's native Git build integration disconnected, so that nothing
  deploys outside Alchemy.

### R2 signing token

Presigned URLs are signed with an R2 API token that has only "Workers R2 Storage
Bucket Item Write" on `nap-sites`. Its access key id is the token id, and its
secret access key is the SHA-256 of the token value. To rotate, create a new
token with the same scope, update both secrets, deploy, then delete the old one.

## Security model

### Naps and hosts

A nap's code runs in its viewer's browser, as the viewer. There are two ways to
serve one, both at `<root>/<name>`:

- **In Nap's frame** (`kind = 'artifact'`, the default): an iframe without
  `allow-same-origin`, so the nap has an opaque origin and cannot read the
  dashboard or other naps.
- **On its own host** (`kind = 'site'`): the page frames `<name>.<content>`
  without a sandbox, which gives the nap a real origin. On the root's
  registrable domain, such naps can set cookies for the whole site, Access's
  included; a separate content domain prevents that. The name is the origin, so
  a nap that takes a deleted nap's name may meet its old browser storage.

New naps are private or open to everyone who can sign in, by the instance's
`defaultAccess`. Only the owner changes access, settings, the URL, or the owner,
or deletes a nap; editors publish and restore. Versions are immutable, and a
restore only moves the live pointer.

On the root, the Worker checks the JWT Access adds to every request, so a path
left outside Access cannot be used to claim to be someone. Local stages have no
Access and trust the headers.

Access cannot protect the naps' hosts, because its cookie and login pages do not
work in a frame on another site. There, Access lets everything through and the
Worker checks its own session: the page on the root gets a one-time token and
posts it to the host, which sets a cookie for that host only. Other pages in the
same cookie partition carry that cookie too, so everything but a page load must
be same-origin.

### Paths without Access

These are the only root paths that bypass Access. Each one has its own Access
application in `alchemy.run.ts`, and the Worker checks a credential itself:

| Path                | Access app            | Credential                                                                   |
| ------------------- | --------------------- | ---------------------------------------------------------------------------- |
| `/_nap/api/*`       | `AgentApiAccess`      | agent token                                                                  |
| `/_nap/frame/*`     | `ArtifactFrameAccess` | frame token                                                                  |
| `/_nap/hooks/slack` | `SlackHookAccess`     | Slack's signature; only with Slack access requests or share notifications on |

Code on these paths must never call `getIdentity()` or `ensureProfile()`: a
token must not keep its owner active. A new bypassed path must also be added to
`bypassesAccess` in `src/worker.ts`, or the JWT check refuses it.

Cloudflare's Security Center reports each of these applications as
"Overprovisioned Access Policies". That is expected; archive the insight.

### Tokens

D1 stores only hashes, and Nap never logs a token.

- **Agent tokens** act as their owner with less power: they can publish, but not
  change access on an existing nap, rename, or delete. On someone else's nap
  they must send the live version they read, so an agent cannot overwrite a
  change it has not seen. A token stops working when its owner has not come
  through Access for some time, so people that Access removes lose theirs.
- **Frame tokens** are in the frame's URL, because the frame has no Access
  cookie. The Worker rechecks the person's access on every request, and the bar
  renews the token through a path that Access protects.
- **Source repos** get Git tokens for one repo that last 15 minutes. A build's
  commit must be the head of `main` and contain the live version's commit.
  Artifacts allows force-pushes, so that check, not Git, protects published
  work. Nap cannot prove that a build came from its commit.
- **Drafts** can be claimed only by the owner of the token that uploaded them.
  Uploads without a token were removed: anyone could upload one and send the
  link to someone who can view a nap.

### Browser connections

With `network` in `instance/config.ts` (`src/lib/network.ts`), a Content Security
Policy limits where a nap may send what it reads: Nap's endpoints for that nap,
the hosts the instance allows (`allow`), and those in the nap's `nap.json`.
`network.naps` gives a named nap more hosts, only to keep it working until its
next publish lists them; remove the entry then, and before a name changes hands.
Links, popups, WebRTC, and `nap.fetch` (which has its own list) are not limited,
and a service worker already installed on a nap's own host can serve earlier
responses until it updates.

A **sealed** nap (`"sealed": true`) is the only kind that gets data an extension
limits to a group. It reaches Nap and the `allow` hosts only. Chrome also blocks
WebRTC for it; as of December 2026 no browser enforced CSP's `webrtc 'block'`.
What a sealed nap writes into its own collections, files, and channels can be
read by everyone who can view it, so share one only with people who may see its
data.

### Code with secrets

- **Extensions** are server code with the deployment's secrets, so review them
  like Nap's own. Pages hold no secrets.
- **Channel servers** are a nap's own JavaScript. They run in a Dynamic Worker
  without bindings or network.
- **`nap.fetch`** sends nothing of the viewer's: no cookies and no Access
  headers.

## Extensions

Each folder in `instance/extensions/<name>/` becomes `nap.<name>` for pages, an
endpoint at `/_nap/ext/<name>/*`, and an instructions topic. The contract is in
`nap.extension.ts`. An extension gets only the secrets it declares from
`NAP_EXTENSION_SECRETS`. `instance/extensions/groups.ts` can name groups of
people, so an extension can keep some answers to them.

## The kit

`kit/` is the project agents start a content page from, and `kit/KIT.md` is its
guide. Pages bundle it when they build, so a change reaches new pages only. A
deployment changes it without changing Nap (`scripts/lib/kit.ts`):

- `instance/kit/<path>` replaces or adds the file at `kit/<path>`. Themes go in
  `src/theme/instance.css` and `theme.json`, their fonts in `src/assets/fonts/`.
  Prefer tokens to replacing a component: a replaced file no longer follows
  Nap's.
- `instance/instructions/<topic>.md` is added to the end of that instructions
  topic (`kit.md` to `KIT.md`), or is a topic of its own.

## Apps

A Nap has one app: an Artifacts repo with a launcher per platform that holds
every app made for it. People install it from TestFlight, Google Play's internal
testing, or over USB on a reMarkable 2. Agents build without signing, and Nap
signs and uploads. What isn't in the code:

- **By hand at Apple.** Nap never creates the App ID, the profile, or the app
  record. App extensions are the exception: Nap makes theirs. Testers must be
  App Store Connect users, so Nap invites them, which needs a team key with the
  Admin role.
- **Cloud signing** leaves app extensions out of the build.
- **By hand at Google.** While the app is a draft in Play Console, Play only
  takes draft releases, which someone rolls out by hand.
- **reMarkable** needs xovi and AppLoad on the tablet. The first install is
  `remarkable/scripts/install` in the app repo; after that the launcher updates
  itself.
- Deploys with apps need Docker, to build the signer's image.
