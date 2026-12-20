import type { AutomaticCapability } from "~/lib/capabilities";
/**
 * What makes a Nap deployment its own: its domain and its organisation. The values live in
 * instance/config.ts, which each deployment provides (see instance.example/).
 * The app (server and browser) and the infrastructure read it. Cloud resource IDs and Access
 * settings for production are in infra/production.ts.
 *
 * Keep it free of secrets: it is bundled into the browser code.
 */
export type NapConfig = {
  /**
   * The dashboard host. Naps in Nap's frame are at <rootDomain>/<name>.
   */
  rootDomain: string;
  /**
   * Where naps on their own host are served: <name>.<contentDomain>, so the TLS certificate must
   * cover that wildcard (Universal SSL covers one level below the zone apex). Defaults to
   * rootDomain.
   *
   * A nap on its own host runs its own code unsandboxed, so it can set cookies for its parent
   * domain. On the root's registrable domain (nap.example.com is example.com) that reaches
   * every host of the organisation. A separate registrable domain, such as
   * exampleusercontent.com, keeps those naps away from the root's cookies: set it here and
   * describe its zone in production.ts (`content`). Old <name>.<rootDomain> links then redirect.
   */
  contentDomain?: string;
  /** Who "everyone" means in the UI and agent docs: the people Cloudflare Access lets in. */
  orgName: string;
  /**
   * What this deployment calls itself where people see it: the browser tab, "Back to …" links, and
   * the home button in the Nap bar. Defaults to "Nap".
   */
  name?: string;
  /**
   * Who can see a new artifact or site until its owner changes it: "private" (only the owner) or
   * "everyone" (everyone Access lets in). Updates keep the access the owner chose.
   */
  defaultAccess: "private" | "everyone";
  /** Who agents send feature requests to. */
  admin: string;
  /**
   * Native apps. null turns them off. A Nap has one app: one source repo (app-<app>) with a
   * folder per platform, and each platform it has on gets a launcher that holds every app.
   * The platforms are iOS, Android, and reMarkable.
   */
  apps: {
    /** The app's slug on Nap. Its repo is app-<app>. */
    app: string;
    /**
     * iOS: signed for the App Store and distributed through TestFlight. Leave it out for no iOS.
     * The signing certificate and the App Store Connect key are secrets (see alchemy.run.ts). The
     * App ID, the App Store profile, and the app record are made by hand in the developer account;
     * Nap never creates them.
     */
    ios?: {
      /** The Apple developer team that owns the certificate and profiles. */
      teamId: string;
      /**
       * The app record's Apple ID (App Store Connect → the app → App Information). null until
       * the app record exists: agents can work on the app, and publishing waits for it.
       */
      appStoreId: string | null;
      /** The app record's bundle id, an explicit App ID such as com.example.nap. */
      bundleId: string;
      /**
       * The App Store provisioning profile for that bundle id, by its name. Not needed with
       * `signing.cloud`, where Xcode manages the profile.
       */
      profileName?: string;
      /**
       * Who signs builds. Left out, Nap does: in its signer container, with the deployment's own
       * Apple Distribution certificate (NAP_APPLE_SIGNING_PEM) and `profileName`.
       *
       * `cloud`: Apple's cloud-managed distribution certificate. It needs no certificate of the
       * deployment's own, so it takes none of the team's few distribution certificates. Only
       * Xcode can sign with it, so a macOS job in the deployment's config repository does: the
       * workflow infra/config-repo-sign-ios.yml, which Nap starts for each build. Nap needs
       * NAP_SIGNING_GITHUB_TOKEN to start it, and the job reaches Nap with NAP_SIGNING_SECRET.
       * The build goes live once the job hands the signed app back, a minute or two later.
       */
      signing?: {
        cloud: {
          /** The config repository on GitHub, as owner/name. */
          repository: string;
          /** The workflow's file name there. Defaults to sign-ios.yml. */
          workflow?: string;
          /** The branch the workflow runs from. Defaults to main. */
          ref?: string;
        };
      };
      /**
       * Capabilities that apps in the launcher may turn on for the App ID by declaring them in
       * app.json, such as ["push-notifications", "healthkit"]. Leave it out to allow every one
       * Nap can turn on (src/lib/capabilities.ts); [] allows none. The rest become warnings
       * inside the launcher.
       */
      capabilities?: Array<AutomaticCapability>;
    };
    /**
     * Android: signed by Nap with the Play upload key and distributed through Google Play's
     * internal testing track. Leave it out for no Android. The upload key and the Play service
     * account are secrets (see alchemy.run.ts). The app in Play Console is made by hand; Nap
     * never creates it.
     */
    android?: {
      /** The app's package name in Play Console, such as com.example.nap. */
      packageName: string;
      /**
       * The internal testing opt-in link (Play Console → Test and release → Internal testing →
       * Testers → How testers join your test). null until the app exists: agents can work on the
       * app and publish, and the dashboard shows how to get it once this is set.
       */
      testersUrl: string | null;
      /**
       * Notifications to Android phones (with `notifications` on): the Firebase app for this
       * package, from its google-services.json. These identify the app and are not secret; the
       * launcher gets them from Nap. Nap sends through Firebase Cloud Messaging as the Play
       * service account, which needs the role Firebase Cloud Messaging API Admin in this project.
       * Leave it out for no notifications on Android.
       */
      firebase?: {
        /** project_info.project_id */
        projectId: string;
        /** project_info.project_number */
        senderId: string;
        /** client[].client_info.mobilesdk_app_id */
        appId: string;
        /** client[].api_key[].current_key */
        apiKey: string;
      };
    };
    /**
     * reMarkable: a launcher for the reMarkable 2 tablet, run by AppLoad. Leave it out for no
     * reMarkable. Nap stores the zipped AppLoad folder as it is uploaded; tablets sign in with a
     * Nap token and update themselves from it. Nothing to set up: `{}` turns it on.
     */
    remarkable?: Record<string, never>;
  } | null;
  /**
   * Notifications: pages and apps send them with nap.notify, to everyone else who can see the
   * page. Browsers get them once the person turns them on (the bell in the dashboard's bar); the
   * iOS app gets them when the deployment has an APNs key (NAP_APNS_KEY_ID and
   * NAP_APNS_PRIVATE_KEY). Off when left out.
   */
  notifications?: boolean;
  /**
   * The network rule: naps' pages may only load from and connect to Nap, these hosts, and the
   * hosts each nap lists under "network" in its nap.json (src/lib/network.ts). Off when left out.
   *
   * - allow: hosts every nap may use, sealed ones too, such as fonts.googleapis.com.
   * - naps: more hosts for a named nap, only to keep an existing nap working until its next
   *   publish lists them itself. Remove the entry then, and before a name changes hands.
   * - sealed: naps that are sealed although their nap.json does not say so yet, for the same
   *   reason. Only sealed naps get data limited to a group from extensions.
   */
  network?: { allow?: string[]; naps?: Record<string, string[]>; sealed?: string[] };
  /** Stop serving idle naps. {} means 30 days and any viewer may wake them. Omit or set days to 0 to disable. */
  sleep?: { days?: number; wake?: "viewers" | "editors" };
  /**
   * Channel servers: a site may name JavaScript in its nap.json that Nap runs for a channel, as
   * the authoritative host of a multiplayer game (src/lib/site-channel.ts). It runs in a Dynamic
   * Worker, which needs the Workers Paid plan. Off when left out.
   */
  channelServers?: boolean;
  /**
   * Avatars: everyone has a look (a shape and a colour, src/lib/looks.ts) that they pick on the
   * welcome page, the dashboard shows, and sites and apps draw them with (nap.me(), nap.people(),
   * channel presence). Off, nobody has one: people only pick a name, shape and color are null,
   * and the agent instructions leave looks out. Off when left out.
   */
  avatars?: boolean;
  /**
   * Access requests: someone who opens a nap that is not shared with them can ask its owner for
   * it, and the owner hears through these channels and answers in one click (invite them, or
   * share it with everyone). Off, the page only says to ask the owner. Off when left out.
   *
   * - "slack": a direct message from the Nap Slack app, with buttons. Needs NAP_SLACK_BOT_TOKEN
   *   and NAP_SLACK_SIGNING_SECRET, and makes <root>/_nap/hooks/slack skip Access (Slack calls it
   *   when the owner clicks a button; the Worker checks Slack's signature).
   */
  accessRequests?: { channels: Array<"slack"> };
  /**
   * Share notifications: someone added to a nap's people hears about it once, through these
   * channels, and can mute them (from the message, or on /settings). Sharing with everyone tells
   * no one. Off when left out.
   *
   * - "slack": a direct message from the Nap Slack app, found by the person's email. Needs
   *   NAP_SLACK_BOT_TOKEN and NAP_SLACK_SIGNING_SECRET, and makes <root>/_nap/hooks/slack skip
   *   Access (Slack calls it when someone mutes them from the message).
   */
  shareNotifications?: { channels: Array<"slack"> };
  /**
   * Example requests the dashboard rotates through under "Ask your agent", such as
   * `{ kind: "site", text: "where we vote on the offsite venue" }`. Each reads after
   * "Make me a site", "Make me an artifact", or "Make me an app". Optional: Nap has generic ones.
   */
  examples?: Array<{ kind: "site" | "artifact" | "app"; text: string }>;
};

import { napConfig } from "./instance/config.ts";
export { napConfig };

export function idleDays(setting: NapConfig["sleep"]) {
  return setting ? (setting.days ?? 30) : 0;
}

/** The deployment's name as people see it (napConfig.name), "Nap" unless the instance sets one. */
export const NAP_NAME = napConfig.name?.trim() || "Nap";
