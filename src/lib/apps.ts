import { Effect, Schema } from "effect";
import type { AgentIdentity } from "~/lib/agent-auth";
import { appTemplateFiles } from "~/lib/app-template";
import {
  AppleError,
  buildUploadStatus,
  ensureCapabilities,
  EXTENSION_SUFFIX,
  extensionProfile,
  latestTestFlightBuildNumber,
  signingProfile,
  toBase64,
  uploadToTestFlight,
} from "~/lib/apple";
import {
  AUTOMATIC_CAPABILITIES,
  type AutomaticCapability,
  type CapabilityRequests,
  planCapabilities,
  readRequests,
} from "~/lib/capabilities";
import { cloudSigning, isSigningJob, type SigningJob, startSigningJob } from "~/lib/cloud-signing";
import { latestPlayVersionCode, PlayError, playConfigured, uploadToPlay } from "~/lib/google-play";
import { slugify } from "~/lib/nap-server";
import { apnsConfig } from "~/lib/notifications";
import {
  checkRepoCommit,
  containsCommit,
  createNamedRepo,
  deleteSourceRepo,
  mintSourceToken,
  repoHead,
} from "~/lib/sources";
import { napConfig } from "~/nap.config";
import { SignerBinding } from "~/server/bindings";
import { Database } from "~/server/database";
import type { NapServices } from "~/server/runtime";
import { failNoStore, json, noStore, readJsonObject, readParams } from "~/server/http";
import { inBackground, Settings } from "~/server/platform";
import { Storage } from "~/server/storage";

/**
 * Native apps. See migrations/0018_apps.sql for the tables.
 *
 * A Nap has one app, napConfig.apps.app: one source repo with a folder per platform. Each
 * platform is a target of the app (app_targets), with its own builds, build numbers, and live
 * build. A platform's launcher holds every app the repo has for it.
 *
 * 1. An agent creates the app once: Nap makes its source repo (Artifacts) and returns a Git token.
 * 2. The agent pushes to main, builds a platform's launcher on its own machine, and uploads the
 *    zip with the commit it built: POST /_nap/api/apps/<app>/builds?target=<platform>.
 * 3. Nap checks the commit like a site's (head of main, contains that platform's live build's
 *    commit), stores the upload, numbers the build, lets the platform process it, and makes it
 *    live. What processing means is the platform's own (PLATFORMS below).
 *
 * iOS: Nap signs the launcher with the App Store profile in the signer container and uploads it
 * to App Store Connect before it goes live. Apple processes it for a few minutes; Nap asks Apple
 * how far it got when someone looks at the apps. With cloud signing
 * (napConfig.apps.ios.signing.cloud, src/lib/cloud-signing.ts) a macOS job signs instead: the
 * publish answers while the build is still `signing`, and the build goes to TestFlight and
 * live when the job hands the signed app back (handleSigningApi).
 *
 * Android: the upload is an unsigned Android App Bundle. Nap sets its version code and signs it
 * with the Play upload key in the signer container, then uploads it to Google Play's internal
 * testing track (src/lib/google-play.ts) before it goes live. Without a Play service account, or
 * while Play cannot take it through the API, the signed bundle waits for someone to upload it in
 * Play Console: GET /_nap/api/apps/<app>/targets/android/builds/<id>/bundle.
 *
 * reMarkable: the upload is the zipped AppLoad folder, and Nap keeps it as it is with its
 * SHA-256. The launcher on the tablet asks for the live build with its Nap token and downloads
 * it from GET /_nap/api/apps/<app>/targets/remarkable/builds/<id>/download. The first install
 * is over USB, from the repo.
 *
 * Every person who can sign in can push to and publish the app, and install it.
 */

type AppRow = {
  slug: string;
  title: string;
  sourceRepo: string;
  createdByEmail: string;
  createdAt: string;
  updatedAt: string;
};

type TargetRow = {
  appSlug: string;
  target: string;
  bundleId: string;
  title: string;
  liveBuild: string | null;
  updatedAt: string;
};

type BuildRow = {
  id: string;
  appSlug: string;
  target: string;
  buildNumber: number;
  sourceCommit: string;
  status: "signing" | "ready" | "failed";
  error: string | null;
  notes: string;
  appName: string;
  shortVersion: string;
  xcode: string;
  signedBytes: number;
  testflightState: "processing" | "ready" | "failed" | null;
  testflightError: string | null;
  testflightUpload: string | null;
  testflightKey: string | null;
  testflightCheckedAt: string | null;
  playState: "released" | "draft" | "manual" | null;
  playError: string | null;
  playKey: string | null;
  sha256: string | null;
  contents: string | null;
  filesDeletedAt: string | null;
  createdByEmail: string;
  client: string;
  createdAt: string;
};

const APP_COLUMNS = `slug, title, source_repo AS sourceRepo, created_by_email AS createdByEmail,
  created_at AS createdAt, updated_at AS updatedAt`;
const TARGET_COLUMNS = `app_slug AS appSlug, target, bundle_id AS bundleId, title,
  live_build AS liveBuild, updated_at AS updatedAt`;
const BUILD_COLUMNS = `id, app_slug AS appSlug, target, build_number AS buildNumber,
  source_commit AS sourceCommit, status, error, notes, app_name AS appName,
  short_version AS shortVersion, xcode, signed_bytes AS signedBytes,
  testflight_state AS testflightState, testflight_error AS testflightError,
  testflight_upload AS testflightUpload, testflight_key AS testflightKey,
  testflight_checked_at AS testflightCheckedAt, play_state AS playState,
  play_error AS playError, play_key AS playKey, sha256, contents,
  files_deleted_at AS filesDeletedAt, created_by_email AS createdByEmail, client, created_at AS createdAt`;

/** Workers take request bodies up to 100 MB. Launchers are far smaller. */
export const MAX_APP_BYTES = 95 * 1024 * 1024;
const now = () => new Date().toISOString();

export const appsEnabled = () => napConfig.apps !== null;
/** The one app on Nap, or null when apps are off. */
export const napApp = () => napConfig.apps?.app ?? null;
/** iOS, with the app record once it exists (appStoreId is set). Null until then or without iOS. */
export const testFlightConfig = () => {
  const ios = napConfig.apps?.ios;
  return ios?.appStoreId ? { ...ios, appStoreId: ios.appStoreId } : null;
};

/** The platforms Nap knows. A Nap has the ones its config turns on. */
export type PlatformName = "ios" | "android" | "remarkable";
/** Older scripts publish the iOS launcher as the target "launcher". */
const TARGET_ALIASES: Record<string, PlatformName> = { launcher: "ios" };
const PLATFORM_LABELS: Record<PlatformName, string> = {
  ios: "iOS",
  android: "Android",
  remarkable: "reMarkable",
};
/** The platforms this Nap has on, in order. */
export const platformsOn = (): Array<PlatformName> => [
  ...(napConfig.apps?.ios ? (["ios"] as const) : []),
  ...(napConfig.apps?.android ? (["android"] as const) : []),
  ...(napConfig.apps?.remarkable ? (["remarkable"] as const) : []),
];
export const platformLabel = (name: string) => PLATFORM_LABELS[name as PlatformName] ?? name;
/** Opens the app in the TestFlight app on an iPhone. */
export const testFlightUrl = (appStoreId: string) =>
  `itms-beta://beta.itunes.apple.com/v1/app/${appStoreId}`;
/** How often Nap asks Apple about a build that is still processing. */
const TESTFLIGHT_CHECK_MS = 10 * 1000;

/** What the agent uploaded, on every platform. (iOS uploads are unsigned, hence the name.) */
const uploadKey = (app: string, build: string) => `apps/${app}/builds/${build}/unsigned.zip`;
/** The .ipa signed for the App Store (TestFlight), named after its profile. */
const signedKey = (app: string, build: string, profile: string) =>
  `apps/${app}/builds/${build}/signed-appstore-${profile}.ipa`;

/** What a cloud signing job needs to know about a build (SigningJob), kept until it asks. */
const signingJobKey = (app: string, build: string) => `apps/${app}/builds/${build}/signing.json`;
/** A build still `signing` after this long failed: its request or its signing job died. */
const SIGNING_TIMEOUT_MS = 30 * 60 * 1000;

/** The Android bundle signed with the upload key, for Google Play. */
const signedBundleKey = (app: string, build: string) => `apps/${app}/builds/${build}/signed.aab`;

/** The agent API under /_nap/api/apps. `path` starts after /apps. */
export const handleAppsApi = Effect.fn("handleAppsApi")(function* (
  request: Request,
  url: URL,
  agent: AgentIdentity,
  path: string,
) {
  if (!appsEnabled())
    return yield* failNoStore(404, "Apps are off on this Nap", { code: "apps_off" });
  const method = request.method;
  const db = yield* Database;

  if (path === "" && method === "GET") {
    return json({ apps: yield* listApps(url.origin) }, { headers: noStore });
  }
  if (path === "" && method === "POST") {
    const params = yield* readParams(request, url);
    return yield* createApp(agent, params.slug ?? "", params.title ?? "");
  }
  if (path === "/template" && method === "GET") {
    return json({ files: appTemplateFiles() }, { headers: noStore });
  }

  const match = path.match(/^\/([a-z0-9-]{1,32})(\/.*)?$/);
  if (!match) return yield* failNoStore(404, "Not found");
  const app = yield* getApp(match[1]);
  if (!app) return yield* failNoStore(404, "App not found");
  const rest = match[2] ?? "";

  if (rest === "" && method === "GET") {
    const source = yield* repoHead(app.sourceRepo);
    return json({ app: yield* describeApp(app, url.origin), source }, { headers: noStore });
  }
  if (rest === "/source/token" && method === "POST") {
    const params = yield* readParams(request, url);
    const scope = params.access ?? "write";
    if (scope !== "read" && scope !== "write") {
      return yield* failNoStore(400, 'access must be "read" or "write"');
    }
    const access = yield* mintSourceToken(app.sourceRepo, scope);
    yield* logAppEvent(agent, app.slug, `source-${scope}`);
    return json({ source: access }, { headers: noStore });
  }
  if (rest === "/builds" && method === "POST") {
    return yield* publishBuild(request, url, agent, app);
  }
  if (rest === "/builds" && method === "GET") {
    const results = yield* db.all<BuildRow>(
      `SELECT ${BUILD_COLUMNS} FROM app_builds WHERE app_slug = ? ORDER BY created_at DESC LIMIT 50`,
      app.slug,
    );
    return json({ builds: results.map(describeBuild) }, { headers: noStore });
  }
  // One build: the publish script waits here for a build that a signing job is still signing.
  const buildMatch = rest.match(/^\/builds\/([0-9a-f-]{36})$/);
  if (buildMatch && method === "GET") {
    const build = yield* getBuild(buildMatch[1]);
    if (!build || build.appSlug !== app.slug) return yield* failNoStore(404, "Build not found");
    return json({ build: describeBuild(yield* expireSigning(build)) }, { headers: noStore });
  }
  // The live build of a platform's launcher. Launchers ask this to update themselves.
  const targetMatch = rest.match(/^\/targets\/([a-z][a-z0-9-]{0,31})$/);
  if (targetMatch && method === "GET") {
    const live = yield* liveBuild(app.slug, TARGET_ALIASES[targetMatch[1]] ?? targetMatch[1]);
    if (!live) {
      return yield* failNoStore(404, "This target has no live build", { code: "no_live_build" });
    }
    return json({ build: describeBuild(live) }, { headers: noStore });
  }
  // A reMarkable build as it was uploaded: the tablet downloads it with its token.
  const download = rest.match(/^\/targets\/remarkable\/builds\/([0-9a-f-]{36})\/download$/);
  if (download && (method === "GET" || method === "HEAD")) {
    if (!platformsOn().includes("remarkable")) return yield* failNoStore(404, "Not found");
    const build = yield* getBuild(download[1]);
    if (!build || build.appSlug !== app.slug || build.target !== "remarkable") {
      return yield* failNoStore(404, "Build not found");
    }
    if (build.status !== "ready") return yield* failNoStore(409, "The build is not ready");
    const storage = yield* Storage;
    const object =
      method === "HEAD"
        ? yield* storage.head(uploadKey(app.slug, build.id))
        : yield* storage.get(uploadKey(app.slug, build.id));
    if (!object) return yield* missingBuild(build);
    if (method === "GET") {
      yield* logAppEvent(agent, app.slug, "download", {
        target: build.target,
        buildNumber: build.buildNumber,
      });
    }
    return new Response(method === "GET" ? (object as R2ObjectBody).body : null, {
      headers: {
        ...noStore,
        "content-type": "application/zip",
        "content-length": String(object.size),
        "content-disposition": `attachment; filename="${app.slug}-remarkable-${build.buildNumber}.zip"`,
        "x-nap-build-number": String(build.buildNumber),
        ...(build.sha256 ? { "x-nap-sha256": build.sha256 } : {}),
      },
    });
  }
  // An Android build signed for Google Play, for the first upload by hand in Play Console.
  const bundle = rest.match(/^\/targets\/android\/builds\/([0-9a-f-]{36})\/bundle$/);
  if (bundle && method === "GET") {
    if (!platformsOn().includes("android")) return yield* failNoStore(404, "Not found");
    const build = yield* getBuild(bundle[1]);
    if (!build || build.appSlug !== app.slug || build.target !== "android" || !build.playKey) {
      return yield* failNoStore(404, "Build not found");
    }
    const object = yield* (yield* Storage).get(build.playKey);
    if (!object) return yield* missingBuild(build);
    yield* logAppEvent(agent, app.slug, "download", {
      target: build.target,
      buildNumber: build.buildNumber,
    });
    return new Response(object.body, {
      headers: {
        ...noStore,
        "content-type": "application/octet-stream",
        "content-length": String(object.size),
        "content-disposition": `attachment; filename="${app.slug}-android-${build.buildNumber}.aab"`,
        "x-nap-build-number": String(build.buildNumber),
      },
    });
  }
  return yield* failNoStore(404, "Not found");
});

const createApp = Effect.fnUntraced(function* (
  agent: AgentIdentity,
  rawSlug: string,
  rawTitle: string,
) {
  const slug = slugify(rawSlug);
  if (!slug) {
    return yield* failNoStore(400, "slug is required: lowercase letters, numbers, and hyphens");
  }
  const title = rawTitle.trim().slice(0, 120) || slug;
  const only = napApp();
  if (only && slug !== only) {
    return yield* failNoStore(
      409,
      `This Nap has one app, ${only}. Add yours to it: node nap-publish.mjs app clone ${only}`,
      { code: "one_app" },
    );
  }
  if (yield* getApp(slug)) {
    return yield* failNoStore(409, `The app ${slug} already exists. Clone it instead.`, {
      code: "app_exists",
    });
  }
  const repo = yield* createNamedRepo(`app-${slug}`, title);
  const db = yield* Database;
  const inserted = yield* db.run(
    `INSERT INTO apps (slug, title, source_repo, created_by_email) VALUES (?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
    slug,
    title,
    repo,
    agent.email,
  );
  if (inserted.changes !== 1) {
    yield* deleteSourceRepo(repo);
    return yield* failNoStore(409, `The app ${slug} already exists. Clone it instead.`, {
      code: "app_exists",
    });
  }
  const access = yield* mintSourceToken(repo, "write");
  yield* logAppEvent(agent, slug, "create");
  return json(
    {
      app: { slug, title },
      source: access,
      next: "Start from the template (GET /_nap/api/apps/template), push it to main, then build a platform's launcher and POST it to /_nap/api/apps/<slug>/builds?target=<platform>.",
    },
    { status: 201, headers: noStore },
  );
});

/** An app inside a launcher, from its app.json. */
export type BuildApp = { slug: string; title: string; summary: string };

/**
 * ?apps=: the apps in the launcher, as JSON [{ slug, title, summary }]. The publish script reads
 * them from app.json. Anything else is left out: the list is only shown, never trusted.
 */
function parseContents(raw: string | null): Array<BuildApp> | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return null;
    const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
    return value
      .slice(0, 50)
      .map((item) => ({
        slug: text(item?.slug, 80),
        title: text(item?.title, 80),
        summary: text(item?.summary, 240),
      }))
      .filter((item) => item.slug)
      .map((item) => ({ ...item, title: item.title || item.slug }));
  } catch {
    return null;
  }
}

function readContents(raw: string | null): Array<BuildApp> | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Array<BuildApp>;
  } catch {
    return null;
  }
}

/**
 * POST /_nap/api/apps/<app>/builds?target=<platform>&sourceCommit=<sha>&notes=<text>&apps=<json>
 * Body: a zip of the platform's launcher (content-type application/zip). target may be left out
 * when the Nap has one platform.
 */
const publishBuild = Effect.fnUntraced(function* (
  request: Request,
  url: URL,
  agent: AgentIdentity,
  app: AppRow,
) {
  const on = platformsOn();
  const asked = (url.searchParams.get("target") ?? "").trim();
  const target = asked ? (TARGET_ALIASES[asked] ?? asked) : on.length === 1 ? on[0] : "";
  const commit = (url.searchParams.get("sourceCommit") ?? "").trim().toLowerCase();
  const notes = (url.searchParams.get("notes") ?? "").trim().slice(0, 2000);
  const contents = parseContents(url.searchParams.get("apps"));
  if (app.slug !== napApp()) {
    return yield* failNoStore(400, `This Nap only publishes the app ${napApp()}.`, {
      code: "not_distributed",
    });
  }
  if (!on.includes(target as PlatformName)) {
    return yield* failNoStore(
      400,
      on.length
        ? `target must be a platform this Nap has: ${on.join(", ")}`
        : "This Nap has no platforms on. Ask the admin.",
      { code: "not_distributed" },
    );
  }
  const platform = PLATFORMS[target as PlatformName];
  yield* platform.ready();
  const size = Number(request.headers.get("content-length"));
  const body = request.body;
  if (!body || !Number.isFinite(size) || size <= 0) {
    return yield* failNoStore(411, "Send the zipped launcher as the body, with a content-length");
  }
  if (size > MAX_APP_BYTES) return yield* failNoStore(413, "The build is larger than 95 MB");
  const db = yield* Database;
  const storage = yield* Storage;

  let targetRow = yield* getTarget(app.slug, target);
  const live = targetRow?.liveBuild ? yield* getBuild(targetRow.liveBuild) : null;
  yield* checkRepoCommit(app.sourceRepo, commit, live?.sourceCommit ?? null);

  if (!targetRow) {
    yield* db.run(
      `INSERT INTO app_targets (app_slug, target, bundle_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`,
      app.slug,
      target,
      platform.targetId(app.slug),
    );
    targetRow = yield* getTarget(app.slug, target);
    if (!targetRow) return yield* failNoStore(500, `Could not add the ${target} target`);
  }

  const lowest = yield* platform.lowestBuildNumber();
  yield* db.run(
    `UPDATE app_targets SET next_build_number = MAX(next_build_number, ?)
     WHERE app_slug = ? AND target = ?`,
    lowest,
    app.slug,
    target,
  );
  const numbered = yield* db.first<{ buildNumber: number }>(
    `UPDATE app_targets SET next_build_number = next_build_number + 1
     WHERE app_slug = ? AND target = ? RETURNING next_build_number - 1 AS buildNumber`,
    app.slug,
    target,
  );
  const buildNumber = numbered!.buildNumber;
  const id = crypto.randomUUID();
  yield* db.run(
    `INSERT INTO app_builds (id, app_slug, target, build_number, source_commit, status, notes,
                             contents, unsigned_bytes, created_by_email, client)
     VALUES (?, ?, ?, ?, ?, 'signing', ?, ?, ?, ?, ?)`,
    id,
    app.slug,
    target,
    buildNumber,
    commit,
    notes,
    contents && JSON.stringify(contents),
    size,
    agent.email,
    agent.client.slice(0, 80),
  );

  const failBuild = (status: number, error: string) =>
    db
      .run("UPDATE app_builds SET status = 'failed', error = ? WHERE id = ?", error, id)
      .pipe(Effect.andThen(failNoStore(status, error, { code: "build_failed", buildId: id })));

  yield* storage.put(uploadKey(app.slug, id), fixedLength(body, size), {
    httpMetadata: { contentType: "application/zip" },
  });

  // The platform's own step, before the build goes live: a build it refuses never does.
  const processed = yield* platform.process({
    app: app.slug,
    build: id,
    buildNumber,
    notes,
    failBuild,
  });
  const page = `${url.origin}/app`;
  const answer = {
    ok: true,
    app: app.slug,
    target,
    buildNumber,
    buildId: id,
    sourceCommit: commit,
    installPage: page,
  };
  // Someone else finishes the build (a signing job): it stays `signing` and is not live yet.
  if ("pending" in processed) {
    yield* logAppEvent(agent, app.slug, "publish-signing", { target, buildNumber, commit });
    return json(
      {
        ...answer,
        status: "signing",
        ...processed.response,
        message: processed.message(buildNumber, page),
        readyMessage: processed.readyMessage(buildNumber, page),
      },
      { status: 202, headers: noStore },
    );
  }
  yield* goLive(app, target, id, commit, processed, targetRow.liveBuild);
  yield* logAppEvent(agent, app.slug, "publish", { target, buildNumber, commit });

  return json(
    { ...answer, ...processed.response, message: processed.message(buildNumber, page) },
    { status: 201, headers: noStore },
  );
});

/** What a platform made of a build. */
type Processed = {
  name: string;
  version: string;
  toolchain: string;
  bytes: number;
};

/**
 * Marks a processed build ready and makes it live, unless another build of this target went live
 * meanwhile with commits this one lacks. `known` is the live build when processing began, if
 * the caller knows it.
 */
const goLive = Effect.fnUntraced(function* (
  app: AppRow,
  target: string,
  id: string,
  commit: string,
  processed: Processed,
  known?: string | null,
) {
  const db = yield* Database;
  yield* db.run(
    `UPDATE app_builds SET status = 'ready', app_name = ?, short_version = ?, xcode = ?,
                           signed_bytes = ?
     WHERE id = ?`,
    processed.name,
    processed.version,
    processed.toolchain,
    processed.bytes,
    id,
  );
  let previous = known;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (previous !== undefined) {
      const moved = yield* db.run(
        `UPDATE app_targets SET live_build = ?1, title = CASE WHEN ?2 = '' THEN title ELSE ?2 END,
                                updated_at = ?3
         WHERE app_slug = ?4 AND target = ?5 AND live_build IS ?6`,
        id,
        processed.name,
        now(),
        app.slug,
        target,
        previous,
      );
      if (moved.changes === 1) break;
    }
    const current = yield* getTarget(app.slug, target);
    const currentBuild = current?.liveBuild ? yield* getBuild(current.liveBuild) : null;
    if (
      currentBuild &&
      !(yield* containsCommit(app.sourceRepo, commit, currentBuild.sourceCommit))
    ) {
      return yield* failNoStore(
        409,
        `Build ${currentBuild.buildNumber} of ${target} went live while this one was processed, and this build does not contain its commit. Pull, build again, and publish.`,
        { code: "source_not_descendant", buildId: id },
      );
    }
    previous = current?.liveBuild ?? null;
  }
  yield* db.run("UPDATE apps SET updated_at = ? WHERE slug = ?", now(), app.slug);
  yield* inBackground(deleteOldBuildFiles(app.slug, target), "delete old build files");
});

/** What a platform's step gets: the stored upload is at uploadKey(app, build). */
type ProcessInput = {
  app: string;
  build: string;
  buildNumber: number;
  /** What changed, for testers. */
  notes: string;
  /** Marks the build failed and fails the publish with this status and message. */
  failBuild: (status: number, error: string) => Effect.Effect<never, unknown, NapServices>;
};

/**
 * What differs between platforms. Everything else (commits, numbering, storage, going live) is
 * the same for each.
 */
type Platform = {
  /** Fails with an HttpError when the platform cannot publish yet, such as missing setup. */
  ready: () => Effect.Effect<void, unknown, NapServices>;
  /** app_targets.bundle_id: unique per target. */
  targetId: (app: string) => string;
  /** The lowest build number the next build may have. */
  lowestBuildNumber: () => Effect.Effect<number, unknown, NapServices>;
  /**
   * The platform's own step before the build goes live. `pending` when someone else finishes
   * the build later (an iOS cloud signing job): the publish then answers 202 with `message`, and
   * `readyMessage` is what to say once the build is live.
   */
  process: (input: ProcessInput) => Effect.Effect<
    | (Processed & {
        /** Extra fields for the publish answer. */
        response: Record<string, unknown>;
        message: (buildNumber: number, page: string) => string;
      })
    | {
        pending: true;
        response: Record<string, unknown>;
        message: (buildNumber: number, page: string) => string;
        readyMessage: (buildNumber: number, page: string) => string;
      },
    unknown,
    NapServices
  >;
};

const PLATFORMS: Record<PlatformName, Platform> = {
  android: {
    ready: () =>
      Effect.gen(function* () {
        if (!(yield* SignerBinding)) {
          return yield* failNoStore(503, "The app signer is not set up", {
            code: "signer_unavailable",
          });
        }
      }),
    // app_targets.bundle_id is unique across platforms, and the package name is often the iOS
    // bundle id too. describeApp shows the package name itself.
    targetId: () => `android:${napConfig.apps!.android!.packageName}`,
    // Version codes must go above every bundle Google Play has, from any source.
    lowestBuildNumber: () =>
      Effect.gen(function* () {
        if (!(yield* playConfigured)) return 1;
        return (yield* latestPlayVersionCode()) + 1;
      }).pipe(
        Effect.catchTag("PlayError", (error) =>
          failNoStore(503, error.message, { code: "play_unavailable" }),
        ),
      ),
    process: ({ app, build, buildNumber, notes, failBuild }) =>
      Effect.gen(function* () {
        const { packageName, testersUrl } = napConfig.apps!.android!;
        const signed = yield* signBundle(app, build, packageName, buildNumber).pipe(
          Effect.catchTag("SignError", (error: SignError) =>
            failBuild(error.status, error.message),
          ),
        );
        const manual = (reason: string) =>
          Effect.succeed({ state: "manual" as const, error: reason });
        const outcome = (yield* playConfigured)
          ? yield* uploadToPlay(signed.key, buildNumber, notes).pipe(
              Effect.map((upload) => ({ state: upload.state, error: null as string | null })),
              Effect.catchTag("PlayError", (error: PlayError) =>
                error.notFound
                  ? manual(
                      `Google Play does not know the app ${packageName} to Nap yet. Upload the first bundle by hand in Play Console, and check that Nap's service account has access to the app.`,
                    )
                  : failBuild(502, `Uploading to Google Play failed: ${error.message}`),
              ),
            )
          : yield* manual("This Nap has no Google Play service account, so it cannot upload.");
        const db = yield* Database;
        yield* db.run(
          "UPDATE app_builds SET play_state = ?, play_error = ?, play_key = ? WHERE id = ?",
          outcome.state,
          outcome.error,
          signed.key,
          build,
        );
        const bundlePath = `/_nap/api/apps/${app}/targets/android/builds/${build}/bundle`;
        const join = testersUrl
          ? `Testers join once from ${testersUrl}, then install and update it from Google Play.`
          : "";
        return {
          name: "",
          version: signed.versionName,
          toolchain: "",
          bytes: signed.bytes,
          response: {
            packageName,
            play: outcome,
            ...(outcome.state === "manual" ? { signedBundle: bundlePath } : {}),
          },
          message: (number: number, page: string) =>
            outcome.state === "released"
              ? `Build ${number} of the Android app is on internal testing in Google Play. It reaches testers in a few minutes. ${join} ${page} shows how to get it.`.trim()
              : outcome.state === "draft"
                ? `Build ${number} of the Android app is a draft release on internal testing in Google Play: the app is still a draft in Play Console, so ${napConfig.admin} rolls it out there by hand (Test and release → Internal testing). Tell them.`
                : `Build ${number} of the Android app is signed, but Nap did not upload it to Google Play: ${outcome.error} The publish script saved the signed bundle; ${napConfig.admin} uploads it in Play Console (Test and release → Internal testing → Create new release). Tell them.`,
        };
      }),
  },
  remarkable: {
    ready: () => Effect.void,
    targetId: (app) => `${app}.remarkable`,
    lowestBuildNumber: () => Effect.succeed(1),
    // Kept as it came. Nap only checks that it is a zip and records its SHA-256, which the
    // tablet checks after downloading.
    process: ({ app, build, failBuild }) =>
      Effect.gen(function* () {
        const storage = yield* Storage;
        const stored = yield* storage.get(uploadKey(app, build));
        if (!stored) return yield* failBuild(500, "The upload is missing");
        const bytes = new Uint8Array(yield* Effect.promise(() => stored.arrayBuffer()));
        if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
          return yield* failBuild(400, "The build is not a zip of the AppLoad folder");
        }
        const digest = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", bytes));
        const sha256 = [...new Uint8Array(digest)]
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join("");
        const db = yield* Database;
        yield* db.run("UPDATE app_builds SET sha256 = ? WHERE id = ?", sha256, build);
        return {
          name: "reMarkable launcher",
          version: "",
          toolchain: "",
          bytes: bytes.byteLength,
          response: { sha256 },
          message: (number: number) =>
            `Build ${number} of the reMarkable launcher is live. Tablets pick it up the next time the launcher opens, or with Check for updates. The first install on a tablet is over USB: remarkable/scripts/install.`,
        };
      }),
  },
  ios: {
    ready: () =>
      Effect.gen(function* () {
        if (!testFlightConfig()) {
          return yield* failNoStore(
            503,
            `The app record in App Store Connect is not set up yet, so the iOS app cannot be published. Ask ${napConfig.admin}.`,
            { code: "testflight_unavailable" },
          );
        }
        if (cloudSigning()) {
          if (!(yield* Settings).cloudSigning) {
            return yield* failNoStore(
              503,
              `Cloud signing is not set up: this Nap needs NAP_SIGNING_GITHUB_TOKEN and NAP_SIGNING_SECRET. Ask ${napConfig.admin}.`,
              { code: "signer_unavailable" },
            );
          }
          return;
        }
        if (!(yield* SignerBinding)) {
          return yield* failNoStore(503, "The app signer is not set up", {
            code: "signer_unavailable",
          });
        }
      }),
    targetId: () => napConfig.apps!.ios!.bundleId,
    // Build numbers must go above every build App Store Connect has, from any source.
    lowestBuildNumber: () =>
      latestTestFlightBuildNumber().pipe(
        Effect.map((latest) => latest + 1),
        Effect.catchTag("AppleError", (error) =>
          failNoStore(503, error.message, { code: "testflight_unavailable" }),
        ),
      ),
    process: (input) => (cloudSigning() ? startCloudSigning(input) : signAndUpload(input)),
  },
};

/** For the publish message: what happens to an iOS build after TestFlight has it. */
const TESTFLIGHT_NEXT =
  "Apple processes it for a few minutes; then testers install or update it in the TestFlight app.";

/** iOS, signing in Nap: signs the build in the signer container and uploads it to TestFlight. */
const signAndUpload = ({ app, build, buildNumber, failBuild }: ProcessInput) =>
  Effect.gen(function* () {
    const { bundleId } = testFlightConfig()!;
    const signed = yield* signBuild(app, build, bundleId, buildNumber).pipe(
      Effect.catchTags({
        SignError: (error: SignError) => failBuild(error.status, error.message),
        AppleError: (error: AppleError) => failBuild(503, error.message),
      }),
    );
    const upload = yield* uploadToTestFlight(signed.key, signed.shortVersion, buildNumber).pipe(
      Effect.catchTag("AppleError", (error) =>
        failBuild(502, `Uploading to TestFlight failed: ${error.message}`),
      ),
    );
    const db = yield* Database;
    yield* db.run(
      `UPDATE app_builds SET testflight_state = 'processing', testflight_upload = ?,
                                 testflight_key = ?, testflight_checked_at = ?
           WHERE id = ?`,
      upload,
      signed.key,
      now(),
      build,
    );
    return {
      name: signed.appName,
      version: signed.shortVersion,
      toolchain: signed.xcode,
      bytes: signed.bytes,
      response: {
        bundleId,
        testFlight: { state: "processing" },
        capabilities: signed.capabilities,
        capabilityWarnings: signed.capabilityWarnings,
      },
      message: (number: number, page: string) =>
        [
          `Build ${number} of the iOS app is uploaded to TestFlight. ${TESTFLIGHT_NEXT} ${page} shows when it is ready.`,
          capabilityNote(signed),
        ]
          .filter(Boolean)
          .join(" "),
    };
  });

/**
 * iOS with cloud signing: turns on what the build asks for, notes it for the job, and starts the
 * job. The job finishes the build through handleSigningApi.
 */
const startCloudSigning = ({ app, build, failBuild }: ProcessInput) =>
  Effect.gen(function* () {
    const { bundleId } = testFlightConfig()!;
    const storage = yield* Storage;
    // The signer container reads what the build asks for. A Nap without one (cloud signing and
    // no Android never starts it) signs with the basic entitlements only.
    const signer = yield* SignerBinding;
    const unsigned = signer ? yield* storage.get(uploadKey(app, build)) : null;
    const inspected = unsigned
      ? yield* inspectBuild(signer!, unsigned.body, unsigned.size).pipe(
          Effect.catchTag("SignError", (error: SignError) =>
            failBuild(error.status, error.message),
          ),
        )
      : { requests: {}, extensions: [] };
    const capabilities = yield* grantCapabilities(inspected.requests).pipe(
      Effect.catchTag("AppleError", (error: AppleError) => failBuild(503, error.message)),
    );
    const job: SigningJob = {
      entitlementKeys: capabilities.entitlementKeys,
      warnings: capabilities.warnings,
      capabilities: capabilities.granted,
    };
    yield* storage.put(signingJobKey(app, build), JSON.stringify(job), {
      httpMetadata: { contentType: "application/json" },
    });
    yield* startSigningJob(build).pipe(
      Effect.catchTag("SigningJobError", (error) => failBuild(502, error.message)),
    );
    const note = capabilityNote({ capabilityWarnings: capabilities.warnings });
    return {
      pending: true as const,
      response: {
        bundleId,
        capabilities: capabilities.granted,
        capabilityWarnings: capabilities.warnings,
      },
      message: (number: number, page: string) =>
        [
          `Build ${number} of the iOS app is being signed, which takes a minute or two. Then it goes to TestFlight and ${page} shows it.`,
          note,
        ]
          .filter(Boolean)
          .join(" "),
      readyMessage: (number: number, page: string) =>
        [
          `Build ${number} of the iOS app is uploaded to TestFlight. ${TESTFLIGHT_NEXT} ${page} shows when it is ready.`,
          note,
        ]
          .filter(Boolean)
          .join(" "),
    };
  });

/**
 * The signing job's side of cloud signing, at /_nap/api/signing (path is what follows). The job
 * shows the deployment's signing secret instead of a Nap token.
 *
 * GET  /builds/<id>           what to sign: bundle id, build number, team, entitlements, warnings
 * GET  /builds/<id>/unsigned  the unsigned build, as the agent uploaded it
 * PUT  /builds/<id>/signed?name=&version=&xcode=   the signed .ipa: Nap uploads it to TestFlight
 *                             and makes the build live
 * POST /builds/<id>/failed    { "error" }: signing failed, and the build with it
 */
export const handleSigningApi = Effect.fn("handleSigningApi")(function* (
  request: Request,
  url: URL,
  path: string,
) {
  const ios = testFlightConfig();
  if (!ios || !cloudSigning()) return yield* failNoStore(404, "Not found");
  if (!(yield* isSigningJob(request))) return yield* failNoStore(401, "Not the signing job");
  const match = path.match(/^\/builds\/([0-9a-f-]{36})(\/unsigned|\/signed|\/failed)?$/);
  if (!match) return yield* failNoStore(404, "Not found");
  const found = yield* getBuild(match[1]);
  if (!found || found.target !== "ios" || found.appSlug !== napApp()) {
    return yield* failNoStore(404, "Build not found");
  }
  const build = yield* expireSigning(found);
  if (build.status !== "signing") {
    return yield* failNoStore(409, `The build is not waiting to be signed: it is ${build.status}`);
  }
  const rest = match[2] ?? "";
  const method = request.method;
  const storage = yield* Storage;
  const db = yield* Database;
  const failed = (error: string) =>
    db.run(
      "UPDATE app_builds SET status = 'failed', error = ? WHERE id = ? AND status = 'signing'",
      error.slice(0, 2000),
      build.id,
    );

  if (rest === "" && method === "GET") {
    const stored = yield* storage.get(signingJobKey(build.appSlug, build.id));
    const job = (
      stored ? yield* Effect.promise(() => new Response(stored.body).json()) : {}
    ) as Partial<SigningJob>;
    const base = `${url.origin}/_nap/api/signing/builds/${build.id}`;
    return json(
      {
        build: build.id,
        buildNumber: build.buildNumber,
        bundleId: ios.bundleId,
        teamId: ios.teamId,
        entitlementKeys: job.entitlementKeys ?? [],
        warnings: job.warnings ?? {},
        unsigned: `${base}/unsigned`,
        signed: `${base}/signed`,
        failed: `${base}/failed`,
      },
      { headers: noStore },
    );
  }
  if (rest === "/unsigned" && method === "GET") {
    const unsigned = yield* storage.get(uploadKey(build.appSlug, build.id));
    if (!unsigned) return yield* failNoStore(404, "The unsigned build is missing");
    return new Response(fixedLength(unsigned.body, unsigned.size), {
      headers: {
        "content-type": "application/zip",
        "content-length": String(unsigned.size),
        ...noStore,
      },
    });
  }
  if (rest === "/failed" && method === "POST") {
    const body = yield* readJsonObject(request);
    const error =
      typeof body.error === "string" && body.error.trim()
        ? body.error.trim()
        : "Signing failed. The signing job's log has the details.";
    yield* failed(error);
    yield* Effect.logWarning("Cloud signing failed").pipe(
      Effect.annotateLogs({ build: build.id, error: error.slice(0, 500) }),
    );
    return json({ ok: true }, { headers: noStore });
  }
  if (rest === "/signed" && method === "PUT") {
    const size = Number(request.headers.get("content-length"));
    if (!request.body || !Number.isFinite(size) || size <= 0) {
      return yield* failNoStore(411, "Send the .ipa as the body, with a content-length");
    }
    const key = signedKey(build.appSlug, build.id, "cloud");
    yield* storage.put(key, fixedLength(request.body, size), {
      httpMetadata: { contentType: "application/octet-stream" },
    });
    const field = (name: string, length: number) =>
      (url.searchParams.get(name) ?? "").trim().slice(0, length);
    const processed = {
      name: field("name", 120),
      version: field("version", 40),
      toolchain: field("xcode", 20),
      bytes: size,
    };
    // From here a failure is the build's: say so to the job, which fails with it.
    const failBuild = (status: number, error: string) =>
      failed(error).pipe(Effect.andThen(failNoStore(status, error, { code: "build_failed" })));
    const upload = yield* uploadToTestFlight(key, processed.version, build.buildNumber).pipe(
      Effect.catchTag("AppleError", (error) =>
        failBuild(502, `Uploading to TestFlight failed: ${error.message}`),
      ),
    );
    yield* db.run(
      `UPDATE app_builds SET testflight_state = 'processing', testflight_upload = ?,
                             testflight_key = ?, testflight_checked_at = ?
       WHERE id = ?`,
      upload,
      key,
      now(),
      build.id,
    );
    const app = yield* getApp(build.appSlug);
    if (!app) return yield* failBuild(404, "App not found");
    // goLive marks the build ready first, so this failure is not `failed`'s (which only fails
    // builds still signing).
    yield* goLive(app, "ios", build.id, build.sourceCommit, processed).pipe(
      Effect.catchTag("HttpError", (error) => {
        const reason = String(
          (error.body as { error?: unknown } | null)?.error ?? "The build could not go live",
        );
        return db
          .run("UPDATE app_builds SET status = 'failed', error = ? WHERE id = ?", reason, build.id)
          .pipe(Effect.andThen(failNoStore(error.status, reason, { code: "build_failed" })));
      }),
    );
    yield* Effect.logInfo("App event").pipe(
      Effect.annotateLogs({
        action: "publish",
        app: app.slug,
        email: build.createdByEmail,
        client: build.client,
        target: "ios",
        buildNumber: build.buildNumber,
        commit: build.sourceCommit,
        signing: "cloud",
      }),
    );
    return json({ ok: true, buildNumber: build.buildNumber }, { headers: noStore });
  }
  return yield* failNoStore(404, "Not found");
});

/**
 * A build that has been `signing` for too long, as failed: nothing is working on it any more
 * (the publish request died, or a cloud signing job never reported back).
 */
const expireSigning = Effect.fnUntraced(function* (build: BuildRow) {
  if (build.status !== "signing") return build;
  if (Date.now() - Date.parse(build.createdAt) < SIGNING_TIMEOUT_MS) return build;
  const error = cloudSigning()
    ? `The signing job did not finish. Its log is in the config repository's Actions. Ask ${napConfig.admin}.`
    : "Signing did not finish.";
  const db = yield* Database;
  const changed = yield* db.run(
    "UPDATE app_builds SET status = 'failed', error = ? WHERE id = ? AND status = 'signing'",
    error,
    build.id,
  );
  return changed.changes === 1 ? { ...build, status: "failed" as const, error } : build;
});

/** For the publish message: what the build may not use, which the launcher also shows. */
function capabilityNote(signed: Pick<Signed, "capabilityWarnings">) {
  const lines = Object.entries(signed.capabilityWarnings).flatMap(([slug, warnings]) =>
    warnings.map((warning) => `${slug}: ${warning}`),
  );
  return lines.length
    ? `Capabilities the build does not get (the launcher shows these on the app): ${lines.join(" ")}`
    : "";
}

/** Signing a build failed. `status` is the status the agent gets for a new build. */
class SignError extends Schema.TaggedError<SignError>()("SignError", {
  message: Schema.String,
  status: Schema.Number,
}) {}

type Signed = Effect.Success<ReturnType<typeof signBuild>>;

/** Signs a stored unsigned build for the App Store and stores the .ipa. */
const signBuild = Effect.fnUntraced(function* (
  app: string,
  build: string,
  bundleId: string,
  buildNumber: number,
) {
  const storage = yield* Storage;
  const unsigned = yield* storage.get(uploadKey(app, build));
  if (!unsigned) {
    return yield* new SignError({ message: "The unsigned build is missing", status: 500 });
  }
  const signer = yield* SignerBinding;
  if (!signer) {
    return yield* new SignError({ message: "The app signer is not set up", status: 503 });
  }
  // Capabilities first: turning one on makes a new App Store profile, which signing then uses.
  const inspected = yield* inspectBuild(signer, unsigned.body, unsigned.size);
  const capabilities = yield* grantCapabilities(inspected.requests);
  // App Store profiles change with capabilities, from any Nap that shares the App ID, and
  // publishes are rare: ask Apple each time.
  const profile = yield* signingProfile({ fresh: true });
  // Each app extension (the notification service extension) with its own profile. One without
  // is left out of the build, which then signs as without it.
  const extensionProfiles: Record<string, string> = {};
  for (const suffix of inspected.extensions) {
    const found = yield* extensionProfile(bundleId + suffix);
    if (found) extensionProfiles[suffix] = toBase64(found.bytes);
    else {
      yield* Effect.logWarning("App extension left out: no profile").pipe(
        Effect.annotateLogs({ bundleId: bundleId + suffix }),
      );
    }
  }
  const key = signedKey(app, build, profile.id);
  const fresh = yield* storage.get(uploadKey(app, build));
  if (!fresh) {
    return yield* new SignError({ message: "The unsigned build is missing", status: 500 });
  }
  const response = yield* Effect.promise(() =>
    signer.fetch(
      new Request(`${signer.url}/sign`, {
        method: "POST",
        body: fixedLength(fresh.body, fresh.size),
        headers: {
          "content-type": "application/zip",
          "x-bundle-id": bundleId,
          "x-build-number": String(buildNumber),
          "x-profile": toBase64(profile.bytes),
          "x-distribution": "app-store",
          "x-entitlement-keys": capabilities.entitlementKeys.join(","),
          ...(Object.keys(extensionProfiles).length
            ? {
                "x-extension-profiles": toBase64(
                  new TextEncoder().encode(JSON.stringify(extensionProfiles)),
                ),
              }
            : {}),
          ...(Object.keys(capabilities.warnings).length
            ? {
                "x-warnings": toBase64(
                  new TextEncoder().encode(JSON.stringify(capabilities.warnings)),
                ),
              }
            : {}),
        },
      }),
    ),
  );
  if (!response.ok) {
    const body = (yield* Effect.promise(() => response.json().catch(() => ({})))) as {
      error?: string;
    };
    return yield* new SignError({
      message: String(body.error ?? `Signing failed (${response.status})`),
      status: response.status === 400 ? 400 : 502,
    });
  }
  const bytes = Number(response.headers.get("content-length"));
  if (!response.body || !Number.isFinite(bytes) || bytes <= 0) {
    return yield* new SignError({ message: "The signer returned no app", status: 502 });
  }
  yield* storage.put(key, fixedLength(response.body, bytes), {
    httpMetadata: { contentType: "application/octet-stream" },
  });
  const header = (name: string) => {
    const value = response.headers.get(name);
    if (!value) return "";
    try {
      return new TextDecoder().decode(Uint8Array.from(atob(value), (c) => c.charCodeAt(0)));
    } catch {
      return "";
    }
  };
  return {
    bytes,
    key,
    profileId: profile.id,
    appName: header("x-app-name").slice(0, 120),
    shortVersion: header("x-app-short-version").slice(0, 40),
    xcode: header("x-app-xcode").slice(0, 20),
    capabilities: capabilities.granted,
    capabilityWarnings: capabilities.warnings,
  };
});

/** Signs a stored unsigned Android App Bundle with the Play upload key and stores it. */
const signBundle = Effect.fnUntraced(function* (
  app: string,
  build: string,
  packageName: string,
  versionCode: number,
) {
  const storage = yield* Storage;
  const unsigned = yield* storage.get(uploadKey(app, build));
  if (!unsigned) {
    return yield* new SignError({ message: "The unsigned bundle is missing", status: 500 });
  }
  const signer = yield* SignerBinding;
  if (!signer) {
    return yield* new SignError({ message: "The app signer is not set up", status: 503 });
  }
  const response = yield* Effect.promise(() =>
    signer.fetch(
      new Request(`${signer.url}/sign-android`, {
        method: "POST",
        body: fixedLength(unsigned.body, unsigned.size),
        headers: {
          "content-type": "application/octet-stream",
          "x-package-name": packageName,
          "x-build-number": String(versionCode),
        },
      }),
    ),
  );
  if (!response.ok) {
    const body = (yield* Effect.promise(() => response.json().catch(() => ({})))) as {
      error?: string;
    };
    return yield* new SignError({
      message: String(body.error ?? `Signing failed (${response.status})`),
      status: response.status === 400 ? 400 : 502,
    });
  }
  const bytes = Number(response.headers.get("content-length"));
  if (!response.body || !Number.isFinite(bytes) || bytes <= 0) {
    return yield* new SignError({ message: "The signer returned no bundle", status: 502 });
  }
  const key = signedBundleKey(app, build);
  yield* storage.put(key, fixedLength(response.body, bytes), {
    httpMetadata: { contentType: "application/octet-stream" },
  });
  const versionName = response.headers.get("x-app-short-version");
  let decoded = "";
  try {
    decoded = versionName ? atob(versionName).slice(0, 40) : "";
  } catch {}
  return { key, bytes, versionName: decoded };
});

/** More than this is refused before Nap makes an App ID and profile for each extension. */
const MAX_EXTENSIONS = 4;

/** What a build asks for: the NapCapabilities key in its Info.plist, read by the signer. */
const inspectBuild = Effect.fnUntraced(function* (
  signer: NonNullable<Effect.Success<typeof SignerBinding>>,
  body: ReadableStream,
  size: number,
) {
  const response = yield* Effect.promise(() =>
    signer.fetch(
      new Request(`${signer.url}/inspect`, {
        method: "POST",
        body: fixedLength(body, size),
        headers: { "content-type": "application/zip" },
      }),
    ),
  );
  const result = (yield* Effect.promise(() => response.json().catch(() => ({})))) as {
    capabilities?: unknown;
    extensions?: unknown;
    error?: string;
  };
  // A signer from before /inspect, while a new one rolls out: the build asks for nothing.
  if (response.status === 404) {
    yield* Effect.logWarning("The signer cannot inspect builds yet");
    return { requests: {}, extensions: [] };
  }
  if (!response.ok) {
    return yield* new SignError({
      message: String(result.error ?? `Reading the build failed (${response.status})`),
      status: response.status === 400 ? 400 : 502,
    });
  }
  // App extensions by the suffix of their bundle id, such as ".notifications". A signer from
  // before extensions answers none, and drops nothing: it signs as it always has.
  const suffixes = Array.isArray(result.extensions)
    ? result.extensions
        .map((item) => (item as { suffix?: unknown } | null)?.suffix)
        .filter((suffix): suffix is string => typeof suffix === "string")
        .filter((suffix) => EXTENSION_SUFFIX.test(suffix))
    : [];
  if (suffixes.length > MAX_EXTENSIONS) {
    return yield* new SignError({
      message: `The build has more than ${MAX_EXTENSIONS} app extensions`,
      status: 400,
    });
  }
  const extensions = [...new Set(suffixes)];
  return { requests: readRequests(result.capabilities), extensions };
});

/** The launcher's own requests, apart from its apps' (not a valid app slug). */
const NAP_REQUEST = "_nap";

/** Turns on what a build asks for and can have, for the App ID, and says what it cannot. */
const grantCapabilities = Effect.fnUntraced(function* (asked: CapabilityRequests) {
  const allowed = napConfig.apps?.ios?.capabilities;
  // With an APNs key, every launcher gets push notifications: Nap's own notifications reach
  // phones through it (NapKit registers), whatever the apps ask for.
  const push = Boolean(yield* apnsConfig());
  const requests: CapabilityRequests = push
    ? { ...asked, [NAP_REQUEST]: ["push-notifications"] }
    : asked;
  const refuse = (name: AutomaticCapability) => {
    if (push && name === "push-notifications") return null;
    if (allowed && !allowed.includes(name)) {
      return "is not on this Nap's list of capabilities. Ask whoever runs Nap to add it";
    }
    return null;
  };
  const plan = planCapabilities(requests, refuse);
  if (plan.granted.length === 0) return plan;
  const refused = yield* ensureCapabilities(
    plan.granted.map((name) => AUTOMATIC_CAPABILITIES[name].apple),
  );
  if (refused.size === 0) return plan;
  // Apple would not turn some on: warn about those instead.
  return planCapabilities(requests, (name) => {
    const reason = refuse(name);
    if (reason) return reason;
    const apple = refused.get(AUTOMATIC_CAPABILITIES[name].apple);
    return apple ? `could not be turned on: ${apple}` : null;
  });
});

/** A stream with a known length, which R2 and the container need. */
function fixedLength(body: ReadableStream, length: number) {
  const { readable, writable } = new FixedLengthStream(length);
  void body.pipeTo(writable).catch(() => undefined);
  return readable;
}

/**
 * A build that Apple is still processing, with the latest word from App Store Connect. Asks Apple
 * at most every few seconds per build, however many people are looking; a failed check leaves
 * the build as it was.
 */
const refreshTestFlight = Effect.fnUntraced(function* (build: BuildRow) {
  if (build.testflightState !== "processing" || !build.testflightUpload) return build;
  const db = yield* Database;
  const checkedAt = now();
  const claimed = yield* db.run(
    `UPDATE app_builds SET testflight_checked_at = ?
     WHERE id = ? AND testflight_state = 'processing'
       AND (testflight_checked_at IS NULL OR testflight_checked_at < ?)`,
    checkedAt,
    build.id,
    new Date(Date.now() - TESTFLIGHT_CHECK_MS).toISOString(),
  );
  if (claimed.changes !== 1) return build;
  const status = yield* buildUploadStatus(build.testflightUpload).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("TestFlight status check failed").pipe(
        Effect.annotateLogs({ build: build.id, cause: String(cause) }),
        Effect.as(null),
      ),
    ),
  );
  if (!status || status.state === "processing") return build;
  const error = status.state === "failed" ? status.error : null;
  yield* db.run(
    "UPDATE app_builds SET testflight_state = ?, testflight_error = ? WHERE id = ?",
    status.state,
    error,
    build.id,
  );
  yield* Effect.logInfo("TestFlight build processed").pipe(
    Effect.annotateLogs({ build: build.id, state: status.state, error }),
  );
  return { ...build, testflightState: status.state, testflightError: error };
});

// ---- Reading ----

const getApp = Effect.fnUntraced(function* (slug: string) {
  const db = yield* Database;
  return yield* db.first<AppRow>(`SELECT ${APP_COLUMNS} FROM apps WHERE slug = ?`, slug);
});

const getTarget = Effect.fnUntraced(function* (app: string, target: string) {
  const db = yield* Database;
  return yield* db.first<TargetRow>(
    `SELECT ${TARGET_COLUMNS} FROM app_targets WHERE app_slug = ? AND target = ?`,
    app,
    target,
  );
});

const getBuild = Effect.fnUntraced(function* (id: string) {
  const db = yield* Database;
  return yield* db.first<BuildRow>(`SELECT ${BUILD_COLUMNS} FROM app_builds WHERE id = ?`, id);
});

export const liveBuild = Effect.fn("liveBuild")(function* (app: string, target: string) {
  const row = yield* getTarget(app, target);
  return row?.liveBuild ? yield* getBuild(row.liveBuild) : null;
});

/**
 * The TestFlight launcher's live build, with Apple's latest word on processing: what the
 * dashboard's Get the app shows. Null when TestFlight is off or nothing was published yet.
 */
export const testFlightBuild = Effect.fn("testFlightBuild")(function* () {
  const app = napApp();
  if (!testFlightConfig() || !app) return null;
  const build = yield* liveBuild(app, "ios");
  if (!build) return null;
  const fresh = yield* refreshTestFlight(build);
  return {
    buildNumber: fresh.buildNumber,
    name: fresh.appName,
    state: fresh.testflightState,
    error: fresh.testflightError,
  };
});

/** Builds of a target whose files Nap keeps: the newest ready ones, besides the live build. */
export const KEPT_BUILDS = 3;

/**
 * Deletes the R2 files of a target's older builds: everything but the live build, the newest
 * KEPT_BUILDS ready builds, and builds still signing. Nap needs a build's files only while it
 * processes it (and, for reMarkable and Android, to hand recent builds out), so old ones are
 * dead weight. The rows stay, for the history.
 */
export const deleteOldBuildFiles = Effect.fn("deleteOldBuildFiles")(function* (
  app: string,
  target: string,
) {
  const db = yield* Database;
  const storage = yield* Storage;
  const old = yield* db.all<{ id: string }>(
    `SELECT id FROM app_builds
     WHERE app_slug = ?1 AND target = ?2 AND files_deleted_at IS NULL AND status <> 'signing'
       AND id IS NOT (SELECT live_build FROM app_targets WHERE app_slug = ?1 AND target = ?2)
       AND id NOT IN (SELECT id FROM app_builds
                      WHERE app_slug = ?1 AND target = ?2 AND status = 'ready'
                      ORDER BY build_number DESC LIMIT ?3)`,
    app,
    target,
    KEPT_BUILDS,
  );
  for (const { id } of old) {
    const keys = (yield* storage.list(`apps/${app}/builds/${id}/`)).map((item) => item.key);
    if (keys.length > 0) yield* storage.delete(keys);
    yield* db.run("UPDATE app_builds SET files_deleted_at = ? WHERE id = ?", now(), id);
  }
  if (old.length > 0) {
    yield* Effect.logInfo("Deleted old build files").pipe(
      Effect.annotateLogs({ app, target, builds: old.length }),
    );
  }
});

const missingBuild = (build: BuildRow) =>
  build.filesDeletedAt
    ? failNoStore(
        410,
        `Nap no longer keeps this build's files: it keeps the live build and the newest ${KEPT_BUILDS}.`,
        { code: "build_files_deleted" },
      )
    : failNoStore(404, "The build is missing");

function describeBuild(build: BuildRow) {
  return {
    id: build.id,
    target: build.target,
    buildNumber: build.buildNumber,
    sourceCommit: build.sourceCommit,
    status: build.status,
    error: build.error,
    notes: build.notes,
    name: build.appName,
    version: build.shortVersion,
    xcode: build.xcode,
    bytes: build.signedBytes,
    sha256: build.sha256,
    apps: readContents(build.contents),
    filesDeleted: Boolean(build.filesDeletedAt),
    download:
      build.target === "remarkable" && build.status === "ready" && !build.filesDeletedAt
        ? `/_nap/api/apps/${build.appSlug}/targets/remarkable/builds/${build.id}/download`
        : null,
    testFlight: build.testflightState
      ? { state: build.testflightState, error: build.testflightError }
      : null,
    play: build.playState
      ? {
          state: build.playState,
          error: build.playError,
          bundle:
            build.playKey && !build.filesDeletedAt
              ? `/_nap/api/apps/${build.appSlug}/targets/android/builds/${build.id}/bundle`
              : null,
        }
      : null,
    by: build.createdByEmail,
    client: build.client,
    createdAt: build.createdAt,
  };
}

const describeApp = Effect.fnUntraced(function* (app: AppRow, _origin: string) {
  const db = yield* Database;
  const targets = yield* db.all<TargetRow>(
    `SELECT ${TARGET_COLUMNS} FROM app_targets WHERE app_slug = ? ORDER BY target`,
    app.slug,
  );
  const builds = yield* Effect.forEach(
    targets,
    (target) =>
      target.liveBuild
        ? getBuild(target.liveBuild).pipe(
            Effect.flatMap((build) => (build ? refreshTestFlight(build) : Effect.succeed(null))),
          )
        : Effect.succeed(null),
    { concurrency: "unbounded" },
  );
  return {
    slug: app.slug,
    title: app.title,
    createdBy: app.createdByEmail,
    createdAt: app.createdAt,
    updatedAt: app.updatedAt,
    targets: targets.map((target, index) => ({
      target: target.target,
      platform: platformLabel(target.target),
      bundleId:
        target.target === "ios"
          ? (napConfig.apps?.ios?.bundleId ?? target.bundleId)
          : target.target === "android"
            ? (napConfig.apps?.android?.packageName ?? target.bundleId)
            : null,
      title: target.title || target.target,
      live: builds[index] ? describeBuild(builds[index]!) : null,
    })),
  };
});

/** An app with its targets and live builds, as listApps returns them. */
export type App = Effect.Success<ReturnType<typeof describeApp>>;

/** Every app with its targets and live builds. Everyone who can sign in sees all of them. */
export const listApps = Effect.fn("listApps")(function* (origin: string) {
  const db = yield* Database;
  const results = yield* db.all<AppRow>(
    `SELECT ${APP_COLUMNS} FROM apps ORDER BY updated_at DESC LIMIT 200`,
  );
  return yield* Effect.forEach(results, (app) => describeApp(app, origin), {
    concurrency: "unbounded",
  });
});

/** An audit line for app events. Never logs tokens. */
const logAppEvent = (
  agent: AgentIdentity,
  app: string,
  action: string,
  extra: Record<string, unknown> = {},
) =>
  Effect.logInfo("App event").pipe(
    Effect.annotateLogs({
      action,
      app,
      email: agent.email,
      client: agent.client,
      tokenId: agent.tokenId,
      ...extra,
    }),
  );

/**
 * The dashboard's Get the app sheet: the Nap app with each platform this Nap has on and its live
 * build (with what is inside it), and whether the person dismissed the nudge. Null when apps
 * are off or the app has no record yet.
 */
/** How many builds per platform What's new lists. */
const SHEET_HISTORY = 12;

export const appSheet = Effect.fn("appSheet")(function* (email: string, origin: string) {
  const slug = napApp();
  const db = yield* Database;
  const row = slug
    ? yield* db.first<AppRow>(`SELECT ${APP_COLUMNS} FROM apps WHERE slug = ?`, slug)
    : null;
  const app = row ? yield* describeApp(row, origin) : null;
  const profile = yield* db.first<{ dismissed: string | null }>(
    "SELECT app_nudge_dismissed_at AS dismissed FROM profiles WHERE email = ?",
    email,
  );
  // Each platform's recent builds that went through, newest first, for What's new.
  const lives = yield* Effect.forEach(platformsOn(), (target) =>
    Effect.gen(function* () {
      const rows = row
        ? yield* db.all<BuildRow>(
            `SELECT ${BUILD_COLUMNS} FROM app_builds
             WHERE app_slug = ? AND target = ? AND status = 'ready'
             ORDER BY build_number DESC LIMIT ?`,
            row.slug,
            target,
            SHEET_HISTORY,
          )
        : [];
      return {
        target,
        live: app?.targets.find((t) => t.target === target)?.live ?? null,
        history: rows.map(describeBuild),
      };
    }),
  );
  // Who published each build, by the name they picked on Nap rather than their email.
  const emails = [
    ...new Set(
      lives.flatMap((p) => [p.live, ...p.history].flatMap((b) => (b ? [b.by.toLowerCase()] : []))),
    ),
  ];
  const names = emails.length
    ? yield* db.all<{ email: string; name: string | null }>(
        `SELECT lower(email) AS email, display_name AS name FROM profiles
         WHERE lower(email) IN (${emails.map(() => "?").join(", ")})`,
        ...emails,
      )
    : [];
  const nameOf = (by: string) =>
    names.find((n) => n.email === by.toLowerCase())?.name || by.split("@")[0] || by;
  return {
    slug,
    title: app?.title ?? slug ?? "",
    platforms: lives.map((p) => ({
      ...p,
      live: p.live && { ...p.live, byName: nameOf(p.live.by) },
      history: p.history.map((b) => ({ ...b, byName: nameOf(b.by) })),
    })),
    nudgeDismissed: Boolean(profile?.dismissed),
  };
});

/** Hides the nudge for good, for this person. */
export const dismissAppNudge = Effect.fn("dismissAppNudge")(function* (email: string) {
  const db = yield* Database;
  yield* db.run(
    "UPDATE profiles SET app_nudge_dismissed_at = ? WHERE email = ? AND app_nudge_dismissed_at IS NULL",
    now(),
    email,
  );
});
