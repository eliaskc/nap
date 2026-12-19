import * as path from "node:path";
import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { Stack } from "alchemy/Stack";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { napConfig } from "./nap.config.ts";
import { contentAccess, productionSettings } from "./infra/production.ts";
import type { AppSigner } from "./src/lib/app-signer.ts";
import type { SiteChannel } from "./src/lib/site-channel.ts";
import type { SiteLive } from "./src/lib/site-live.ts";

const ROOT_DOMAIN = napConfig.rootDomain;
// Where naps on their own host run: <name>.<CONTENT_DOMAIN>. A separate content domain is a
// registrable domain of its own (napConfig.contentDomain), with its zone in instance/production.ts.
const CONTENT_DOMAIN = napConfig.contentDomain || ROOT_DOMAIN;
const SEPARATE_CONTENT_DOMAIN = CONTENT_DOMAIN !== ROOT_DOMAIN;

export const Database = Cloudflare.D1.Database(
  "Database",
  Effect.gen(function* () {
    const { stage } = yield* Stack;
    return {
      name: stage === "prod" ? "nap" : `nap-${stage}`,
      // Alchemy imports Wrangler's applied migration history before applying new SQL.
      migrations: "./migrations",
    };
  }),
).pipe(RemovalPolicy.retain());

export const Sites = Cloudflare.R2.Bucket(
  "Sites",
  Effect.gen(function* () {
    const { stage } = yield* Stack;
    return {
      name: stage === "prod" ? "nap-sites" : `nap-sites-${stage}`,
      forceDestroy: false,
      // No public domain. Only the Nap Worker serves objects.
      domains: [],
      // Direct uploads: the dashboard PUTs files to presigned R2 URLs from the browser.
      cors: [
        {
          id: "dashboard-direct-uploads",
          allowedMethods: ["PUT" as const],
          allowedOrigins: [`https://${ROOT_DOMAIN}`],
          // The headers the presigned URLs sign and the browser may set.
          allowedHeaders: ["content-type", "if-none-match"],
          maxAgeSeconds: 3600,
        },
      ],
      lifecycleRules: [
        {
          // Unclaimed agent drafts. Published drafts are copied to sites/ and deleted.
          id: "delete-agent-drafts",
          prefix: "drafts/",
          deleteObjectsTransition: {
            condition: { type: "Age" as const, maxAge: 60 * 60 * 24 * 2 },
          },
        },
        {
          // Extensions' caches (nap.extension.ts). They decide themselves how old is too old.
          id: "delete-extension-caches",
          prefix: "extension-cache/",
          deleteObjectsTransition: {
            condition: { type: "Age" as const, maxAge: 60 * 60 * 24 * 7 },
          },
        },
      ],
    };
  }),
).pipe(RemovalPolicy.retain());

// Access policies are reusable account policies, attached to the applications below.
// Everyone: Access lets the request through, and the Worker checks its own credential.
export const Bypass = Cloudflare.Access.Policy("Bypass", {
  name: "Nap bypass",
  decision: "bypass",
  include: ["everyone"],
}).pipe(RemovalPolicy.retain());

// The people in instance/production.ts: emails, and "@domain" for everyone at a domain. They sign
// in with any login method of the Zero Trust team (one-time PIN, Google, ...).
export const People = Cloudflare.Access.Policy("People", {
  name: "Nap people",
  decision: "allow",
  include: (productionSettings().people ?? []).map((entry) =>
    entry.startsWith("@") ? { emailDomain: entry.slice(1) } : { email: entry },
  ),
}).pipe(RemovalPolicy.retain());

/**
 * The policies of an application whose path skips Access: "Nap bypass", or with accessPolicies
 * the given bypassPolicy or a bypass policy of the application's own.
 */
function bypassPolicies(app: string) {
  return Effect.gen(function* () {
    const settings = productionSettings();
    if (!settings.accessPolicies?.length) return [yield* Bypass];
    if (settings.bypassPolicy) return [{ id: settings.bypassPolicy, precedence: 1 }];
    return [{ name: `bypass-${app}`, decision: "bypass" as const, include: ["everyone" as const] }];
  });
}

// The agent API. Agents send a Nap token, not an Access session, so Access must bypass this
// path. The Worker checks the token on every request. Tokens come from /connect, which Access
// protects, so only people that Access allows can get one.
export const AgentApiAccess = Cloudflare.Access.Application(
  "AgentApiAccess",
  Effect.gen(function* () {
    return {
      type: "self_hosted" as const,
      name: "nap-agent-api",
      domain: `${ROOT_DOMAIN}/_nap/api/*`,
      policies: yield* bypassPolicies("nap-agent-api"),
      appLauncherVisible: false,
    };
  }),
).pipe(RemovalPolicy.retain());

// Artifact frames. <root>/<slug> frames the artifact in a sandbox with an opaque origin,
// and requests from that origin may not carry the Access cookie. The frame loads its files from
// <root>/_nap/frame/<token>/ instead. Only the Access-protected artifact page makes tokens; the
// Worker checks the token and the viewer's access on every request.
export const ArtifactFrameAccess = Cloudflare.Access.Application(
  "ArtifactFrameAccess",
  Effect.gen(function* () {
    return {
      type: "self_hosted" as const,
      name: "nap-artifact-frames",
      domain: `${ROOT_DOMAIN}/_nap/frame/*`,
      policies: yield* bypassPolicies("nap-artifact-frames"),
      appLauncherVisible: false,
    };
  }),
).pipe(RemovalPolicy.retain());

// Slack, for access requests and share notifications (napConfig.accessRequests or
// napConfig.shareNotifications with "slack"). Slack calls this path when someone clicks a button
// on a message, without an Access session. The Worker checks Slack's signature, and asks Slack who
// clicked (only the owner can answer a request). Only made when Slack is on.
export const SlackHookAccess = Cloudflare.Access.Application(
  "SlackHookAccess",
  Effect.gen(function* () {
    return {
      type: "self_hosted" as const,
      name: "nap-slack-hook",
      domain: `${ROOT_DOMAIN}/_nap/hooks/slack`,
      policies: yield* bypassPolicies("nap-slack-hook"),
      appLauncherVisible: false,
    };
  }),
).pipe(RemovalPolicy.retain());

// Everything else on the root: people sign in through Access. The Worker checks the JWT Access
// adds to each request against this application's audience (NAP_ACCESS_AUD), so it never has to
// trust the email header alone.
export const HumanAccess = Cloudflare.Access.Application(
  "HumanAccess",
  Effect.gen(function* () {
    const settings = productionSettings();
    return {
      ...settings.humanAccess!,
      policies: settings.accessPolicies?.length
        ? settings.accessPolicies.map((id, index) => ({ id, precedence: index + 1 }))
        : [yield* People],
    };
  }),
).pipe(RemovalPolicy.retain());

export const DraftLimiter = Cloudflare.RateLimit("DRAFT_LIMITER", {
  namespaceId: 1001,
  simple: { limit: 20, period: 60 },
});

export class NapWorker extends Cloudflare.Website.Vite<NapWorker>()(
  "Worker",
  Effect.gen(function* () {
    const { stage } = yield* Stack;
    const production = stage === "prod";
    // Direct uploads sign R2 URLs with an R2 API token that can only read and write objects in
    // the Nap bucket. Deploys read its S3 credentials from the environment (GitHub secrets in
    // CI). Other stages leave them empty, and Nap falls back to uploads through the Worker.
    // Local stages may set all four from the environment: the HTTP tests use fake values.
    const secret = (name: string) => Effect.orDie(Config.Redacted(name));
    const local = (name: string) =>
      isLocalStage()
        ? Effect.orDie(Config.String(name).pipe(Config.withDefault("")))
        : Effect.succeed("");
    const r2AccessKeyId = production
      ? yield* secret("NAP_R2_ACCESS_KEY_ID")
      : yield* local("NAP_R2_ACCESS_KEY_ID");
    const r2SecretAccessKey = production
      ? yield* secret("NAP_R2_SECRET_ACCESS_KEY")
      : yield* local("NAP_R2_SECRET_ACCESS_KEY");
    const devPort = Number(yield* local("NAP_DEV_PORT")) || undefined;
    // iOS apps (napConfig.apps.ios): the Apple Distribution key and certificate (one PEM) that the
    // signer container signs with, and the App Store Connect team key that reads the profile.
    // Production reads them from the environment. Other stages may set them; without them,
    // publishing a build fails with a clear error.
    const optional = (name: string) =>
      Effect.orDie(Config.Redacted(name).pipe(Config.withDefault(Redacted.make(""))));
    const appsInProduction = production && Boolean(napConfig.apps?.ios);
    const plain = (name: string) => Effect.orDie(Config.String(name).pipe(Config.withDefault("")));
    // With cloud signing (napConfig.apps.ios.signing.cloud) Nap has no certificate: a macOS job
    // in the config repository signs with Apple's cloud-managed one. Nap starts that job with a
    // GitHub token (Actions: write on the config repository), and the job shows Nap a secret.
    const cloudSigning = Boolean(napConfig.apps?.ios?.signing?.cloud);
    const appSigningPem =
      appsInProduction && !cloudSigning
        ? yield* secret("NAP_APPLE_SIGNING_PEM")
        : yield* optional("NAP_APPLE_SIGNING_PEM");
    const signingGithubToken =
      appsInProduction && cloudSigning
        ? yield* secret("NAP_SIGNING_GITHUB_TOKEN")
        : yield* optional("NAP_SIGNING_GITHUB_TOKEN");
    const signingSecret =
      appsInProduction && cloudSigning
        ? yield* secret("NAP_SIGNING_SECRET")
        : yield* optional("NAP_SIGNING_SECRET");
    const ascPrivateKey = appsInProduction
      ? yield* secret("NAP_ASC_PRIVATE_KEY")
      : yield* optional("NAP_ASC_PRIVATE_KEY");
    // Android apps (napConfig.apps.android): the Play upload key and its certificate (one PEM)
    // that the signer container signs bundles with, and a Google Cloud service account (its JSON
    // key) with access to the app in Play Console, which uploads them to internal testing.
    // Optional on every stage: without the key, publishing an Android build fails with a clear
    // error; without the service account, Nap signs builds and hands them back for a manual upload.
    const androidUploadPem = yield* optional("NAP_ANDROID_UPLOAD_PEM");
    const playServiceAccount = yield* optional("NAP_PLAY_SERVICE_ACCOUNT");
    // Notifications to the iOS app: an APNs key. Optional; without it, only browsers get them.
    const apnsPrivateKey = yield* optional("NAP_APNS_PRIVATE_KEY");
    // Voice and video between the people on a nap (/_nap/rtc): a Cloudflare Realtime TURN key.
    // Optional on every stage; without it, pages get STUN only, which fails on some networks.
    const turnKeyToken = yield* optional("NAP_TURN_KEY_API_TOKEN");
    // The deployment's extension secrets (nap.extension.ts): one JSON object of strings, such as
    // {"AMPLITUDE_API_KEY": "..."}. Optional on every stage; an extension without its secrets
    // answers that it is not set up.
    const extensionSecrets = yield* optional("NAP_EXTENSION_SECRETS");
    // Access requests and share notifications through Slack: the Slack app's bot token and signing
    // secret. Optional; without them, nobody hears on Slack.
    const slackBotToken = yield* optional("NAP_SLACK_BOT_TOKEN");
    const slackSigningSecret = yield* optional("NAP_SLACK_SIGNING_SECRET");
    return {
      name: production ? "nap" : `nap-${stage}`,
      main: "./src/worker.ts",
      // Alchemy rebuilds when a hashed file changes, and by default it skips gitignored ones such
      // as instance/. Include patterns starting with ../ are hashed without the gitignore rules,
      // so name instance/ that way: a deploy that only changes the instance's config (from its
      // config repository) must still deploy it.
      memo: {
        include: ["**/*", `../${path.basename(process.cwd())}/instance/**`],
        lockfile: true,
      },
      workersDev: { enabled: false, previewsEnabled: false },
      // `alchemy dev` serves on 1337 or the next free port. The HTTP tests pick their own port.
      dev: devPort ? { port: devPort, strictPort: true } : undefined,
      // Preserve host-based routing, including all hosted site subdomains. With a separate
      // content domain, *.<root> stays routed: old links to naps there redirect.
      routes: production
        ? [
            { pattern: `${ROOT_DOMAIN}/*`, zoneName: productionSettings().zoneName },
            { pattern: `*.${ROOT_DOMAIN}/*`, zoneName: productionSettings().zoneName },
            ...(SEPARATE_CONTENT_DOMAIN
              ? [
                  { pattern: `${CONTENT_DOMAIN}/*`, zoneId: productionSettings().content!.zoneId },
                  {
                    pattern: `*.${CONTENT_DOMAIN}/*`,
                    zoneId: productionSettings().content!.zoneId,
                  },
                ]
              : []),
          ]
        : [],
      compatibility: { date: "2026-06-13", flags: ["nodejs_compat"] },
      assets: { runWorkerFirst: true },
      env: {
        DB: Database,
        SITES: Sites,
        DRAFT_LIMITER: DraftLimiter,
        // Live collection updates: one object per site, holding only WebSockets. Exported by
        // src/worker.ts; Alchemy adds the SQLite class migration.
        LIVE: Cloudflare.DurableObject<SiteLive>("LIVE", { className: "SiteLive" }),
        // Multiplayer channels: one object per site and channel name, holding only WebSockets.
        CHANNELS: Cloudflare.DurableObject<SiteChannel>("CHANNELS", { className: "SiteChannel" }),
        // Channel servers (napConfig.channelServers, and always on local stages): loads a site's
        // server code into its channel object as a sandboxed Dynamic Worker. Dynamic Workers
        // need the Workers Paid plan.
        ...(napConfig.channelServers || isLocalStage()
          ? { LOADER: Cloudflare.WorkerLoader("LOADER") }
          : {}),
        // The app signer: a container that signs unsigned iOS builds with rcodesign, and Android
        // App Bundles with the Play upload key (containers/signer). One instance that sleeps when
        // idle; it has no internet access.
        // standard-1 (half a CPU, 4 GB): lite took two minutes to sign a 19 MB app.
        // Only with iOS or Android on: containers need the Workers Paid plan and Docker.
        // Turning both off on a Nap that had them fails to deploy while the Worker still exports
        // AppSigner (Cloudflare refuses the deleted class).
        ...(napConfig.apps?.ios || napConfig.apps?.android
          ? {
              SIGNER: Cloudflare.Container<AppSigner>("SIGNER", {
                className: "AppSigner",
                context: "./containers/signer",
                instanceType: "standard-1",
                maxInstances: 1,
              }),
            }
          : {}),
        // Source repos: one Cloudflare Artifacts repo per site that keeps its source in Nap.
        // Repos are created at runtime; the namespace needs no provisioning.
        // Local stages may name another namespace: the source repo test uses a test namespace.
        SOURCES: yield* Cloudflare.Artifacts.Namespace("Sources", {
          namespace: production
            ? "nap-sites"
            : (yield* local("NAP_SOURCES_NAMESPACE")) || `nap-sites-${namespaceSuffix(stage)}`,
        }),
        // Local stages may set both domains: the browser test of naps on their own host serves
        // them on names that resolve to this machine.
        NAP_ROOT_DOMAIN: production
          ? ROOT_DOMAIN
          : (yield* local("NAP_ROOT_DOMAIN")) || ROOT_DOMAIN,
        NAP_CONTENT_DOMAIN: production
          ? CONTENT_DOMAIN
          : (yield* local("NAP_CONTENT_DOMAIN")) || CONTENT_DOMAIN,
        // Production checks the Access JWT on every root path Access protects
        // (src/lib/access-jwt.ts). Local stages have none: the Worker trusts the headers there,
        // and x-nap-dev-email works.
        NAP_ACCESS_ISSUER: production ? productionSettings().accessIssuer : "",
        NAP_ACCESS_AUD: production ? (yield* HumanAccess).aud : "",
        NAP_R2_ACCOUNT_ID: production
          ? productionSettings().accountId
          : yield* local("NAP_R2_ACCOUNT_ID"),
        NAP_R2_BUCKET: production ? "nap-sites" : yield* local("NAP_R2_BUCKET"),
        NAP_R2_ACCESS_KEY_ID: r2AccessKeyId,
        NAP_R2_SECRET_ACCESS_KEY: r2SecretAccessKey,
        // Local stages only: sign with the signer image run by plain Docker at this URL, for
        // Docker engines where workerd's local containers do not start (such as OrbStack).
        NAP_SIGNER_URL: yield* local("NAP_SIGNER_URL"),
        NAP_APPLE_SIGNING_PEM: appSigningPem,
        NAP_SIGNING_GITHUB_TOKEN: signingGithubToken,
        NAP_SIGNING_SECRET: signingSecret,
        NAP_ASC_PRIVATE_KEY: ascPrivateKey,
        NAP_ASC_KEY_ID: yield* plain("NAP_ASC_KEY_ID"),
        NAP_ASC_ISSUER_ID: yield* plain("NAP_ASC_ISSUER_ID"),
        NAP_ANDROID_UPLOAD_PEM: androidUploadPem,
        NAP_PLAY_SERVICE_ACCOUNT: playServiceAccount,
        NAP_APNS_PRIVATE_KEY: apnsPrivateKey,
        NAP_APNS_KEY_ID: yield* plain("NAP_APNS_KEY_ID"),
        NAP_TURN_KEY_ID: yield* plain("NAP_TURN_KEY_ID"),
        NAP_TURN_KEY_API_TOKEN: turnKeyToken,
        NAP_EXTENSION_SECRETS: extensionSecrets,
        NAP_SLACK_BOT_TOKEN: slackBotToken,
        NAP_SLACK_SIGNING_SECRET: slackSigningSecret,
      },
      observability: { enabled: true },
    };
  }),
) {}

export type NapWorkerEnv = Cloudflare.InferEnv<typeof NapWorker>;

/** Artifacts namespaces allow lowercase letters, digits, and hyphens. */
function namespaceSuffix(stage: string) {
  return (
    stage
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 50) || "dev"
  );
}

/** Stages named local* run only on this machine. The CLI passes its options in ALCHEMY_EXEC_OPTIONS. */
function isLocalStage() {
  let stage: unknown;
  try {
    stage = JSON.parse(process.env.ALCHEMY_EXEC_OPTIONS ?? "{}").stage;
  } catch {}
  if (typeof stage !== "string") {
    const argument = process.argv.indexOf("--stage");
    stage = argument >= 0 ? process.argv[argument + 1] : process.env.ALCHEMY_STAGE;
  }
  return typeof stage === "string" && stage.startsWith("local");
}

export default Alchemy.Stack(
  "Nap",
  {
    providers: Cloudflare.providers(),
    // The account's Alchemy state store. Local stages
    // keep their state on this machine, so local dev and tests need no Cloudflare login.
    state: isLocalStage() ? Alchemy.localState() : Cloudflare.state(),
  },
  Effect.gen(function* () {
    const { stage } = yield* Stack;
    if (stage === "prod") {
      const settings = productionSettings();
      // Use the reviewed live records, not guessed DNS targets or Access policies.
      for (const record of settings.dns) {
        yield* Cloudflare.DNS.Record(record.name.startsWith("*.") ? "SitesDns" : "DashboardDns", {
          zoneId: settings.zoneId,
          name: record.name,
          type: record.type,
          content: record.content,
          proxied: true,
          ttl: record.ttl,
          comment: record.comment,
        }).pipe(RemovalPolicy.retain());
      }
      const humanAccess = yield* HumanAccess;
      // A separate content domain: its records, and (on the Worker) its routes. Its zone stays
      // unmanaged, like the root's.
      if (SEPARATE_CONTENT_DOMAIN) {
        const content = settings.content!;
        for (const record of content.dns) {
          yield* Cloudflare.DNS.Record(
            record.name.startsWith("*.") ? "ContentSitesDns" : "ContentApexDns",
            {
              zoneId: content.zoneId,
              name: record.name,
              type: record.type,
              content: record.content,
              proxied: true,
              ttl: record.ttl,
              comment: record.comment,
            },
          ).pipe(RemovalPolicy.retain());
        }
      }
      // The naps' hosts: <content>/* and *.<content>/* with a separate content domain, else
      // *.<root>/*. Nap's page at <root>/<name> shows each nap in a frame from its host, where
      // Access's cookie would be a third-party cookie and its login pages cannot be framed. So
      // Access lets these hosts through, and the Worker checks a session of its own on every
      // request there, which only that Access-protected page can open (src/lib/host-sessions.ts).
      yield* Cloudflare.Access.Application(
        "ContentAccess",
        Effect.gen(function* () {
          return {
            ...contentAccess(settings)!,
            // Taken from HumanAccess for the order, not for the name: Cloudflare refuses a
            // destination another application still holds, and Alchemy reconciles resources in
            // parallel unless one consumes another's output. When an instance starts (or stops)
            // using a separate content domain, HumanAccess has to let go of *.<root>/* before
            // ContentAccess claims it: otherwise the deploy fails with AccessDestinationConflict
            // and leaves *.<root> without an application until the next run. Consuming an output of
            // HumanAccess makes Alchemy wait for it; the name comes out "nap-content" as before.
            name: Output.interpolate`${humanAccess.name}-content`,
            policies: yield* bypassPolicies("nap-content"),
          };
        }),
      ).pipe(RemovalPolicy.retain());
      yield* AgentApiAccess;
      yield* ArtifactFrameAccess;
      if (
        napConfig.accessRequests?.channels.includes("slack") ||
        napConfig.shareNotifications?.channels.includes("slack")
      ) {
        yield* SlackHookAccess;
      }
    }
    const worker = yield* NapWorker.pipe(RemovalPolicy.retain());
    const database = yield* Database;
    const bucket = yield* Sites;
    return {
      workerName: worker.workerName,
      databaseId: database.databaseId,
      bucketName: bucket.bucketName,
    };
  }),
);
