import { Effect } from "effect";
import { napUrl, type NapKind, type NapPlace } from "~/lib/nap-urls";
import {
  callSlack,
  esc,
  logSlackError,
  respondToSlack,
  slackApp,
  slackUserByEmail,
  slackUserEmail,
} from "~/lib/slack-api";
import { napConfig } from "~/nap.config";
import { Database } from "~/server/database";
import { inBackground, Settings, type SlackApp } from "~/server/platform";

/**
 * Share notifications (napConfig.shareNotifications). When someone is added to a nap's people,
 * Nap tells them once, through the instance's channels: a Slack DM from the Nap app, "Linus
 * shared Apnea paywall v3 with you". `share_notices` remembers who heard about which nap, so a
 * person hears about a nap once, and the people already invited when this was turned on count as
 * told. Nobody hears about a nap they own or shared themselves, and sharing with everyone tells
 * no one.
 *
 * The message's ⋯ menu mutes these (Undo on the message, or /settings, turns them back on) or
 * says the person would rather get them by email, which only counts the wish in `email_wishes`.
 * Clicks come to /_nap/hooks/slack (access-slack.ts) and land in handleShareAction.
 */

const TOPIC = "share";

export const shareNotificationsOn = () => (napConfig.shareNotifications?.channels.length ?? 0) > 0;

const lower = (email: string) => email.trim().toLowerCase();

type SharedNap = {
  slug: string;
  kind: NapKind;
  title: string;
  visibility: string;
  ownerEmail: string;
};

/** What a share message says, for sending it and for drawing it again after a click. */
export type ShareNotice = {
  slug: string;
  title: string;
  napUrl: string;
  sharerName: string;
};

const placeFromSettings = Effect.gen(function* () {
  const { rootDomain, contentDomain } = yield* Settings;
  return { rootDomain, contentDomain, localOrigin: null } satisfies NapPlace;
});

const nameOf = (email: string) =>
  Effect.gen(function* () {
    const db = yield* Database;
    const row = yield* db.first<{ name: string | null }>(
      "SELECT display_name AS name FROM profiles WHERE lower(email) = lower(?)",
      email,
    );
    return row?.name?.trim() || email;
  });

/**
 * Tells everyone on a nap's people list who has not heard about it yet. Call it after any change
 * that may add people, with the person who made it. The work happens in the background, so the
 * change does not wait for Slack.
 */
export const notifyNewViewers = (sharerEmail: string, slug: string) =>
  shareNotificationsOn()
    ? inBackground(tellNewViewers(sharerEmail, slug), "Sending share notifications failed")
    : Effect.void;

const tellNewViewers = Effect.fn("tellNewViewers")(function* (sharerEmail: string, slug: string) {
  const db = yield* Database;
  const nap = yield* db.first<SharedNap>(
    `SELECT slug, kind, title, visibility, created_by_email AS ownerEmail
     FROM sites WHERE slug = ?`,
    slug,
  );
  if (!nap || nap.visibility !== "selected") return;

  const fresh = yield* db.all<{ email: string }>(
    `SELECT DISTINCT lower(v.email) AS email FROM site_viewers v
     WHERE v.site_slug = ?1
       AND NOT EXISTS (SELECT 1 FROM share_notices n
                       WHERE n.site_slug = ?1 AND n.email = lower(v.email))`,
    slug,
  );
  const sharer = lower(sharerEmail);
  const owner = lower(nap.ownerEmail);
  const recipients: Array<string> = [];
  for (const { email } of fresh) {
    // Claim each one first, so two changes at once tell nobody twice.
    const claimed = yield* db.run(
      "INSERT OR IGNORE INTO share_notices (site_slug, email, shared_by_email) VALUES (?, ?, ?)",
      slug,
      email,
      sharer,
    );
    if (claimed.changes !== 1 || email === sharer || email === owner) continue;
    if (yield* isShareMuted(email)) continue;
    recipients.push(email);
  }
  if (recipients.length === 0) return;

  const notice: ShareNotice = {
    slug,
    title: nap.title,
    napUrl: napUrl(nap, yield* placeFromSettings),
    sharerName: yield* nameOf(sharer),
  };
  yield* Effect.forEach(recipients, (email) => sendToSlack(email, notice), {
    concurrency: 4,
    discard: true,
  });
  yield* Effect.logInfo("Share notifications sent").pipe(
    Effect.annotateLogs({ slug, recipients: recipients.length }),
  );
});

export const isShareMuted = (email: string) =>
  Effect.gen(function* () {
    const db = yield* Database;
    const row = yield* db.first(
      "SELECT 1 FROM notification_mutes WHERE email = ? AND topic = ?",
      lower(email),
      TOPIC,
    );
    return Boolean(row);
  });

export const setShareMuted = (email: string, muted: boolean) =>
  Effect.gen(function* () {
    const db = yield* Database;
    if (muted) {
      yield* db.run(
        "INSERT OR IGNORE INTO notification_mutes (email, topic) VALUES (?, ?)",
        lower(email),
        TOPIC,
      );
    } else {
      yield* db.run(
        "DELETE FROM notification_mutes WHERE email = ? AND topic = ?",
        lower(email),
        TOPIC,
      );
    }
  });

/** Counts that this person would rather get notifications by email. Once per person. */
export const wishForEmail = (email: string) =>
  Effect.gen(function* () {
    const db = yield* Database;
    yield* db.run("INSERT OR IGNORE INTO email_wishes (email) VALUES (?)", lower(email));
  });

const hasWishedForEmail = (email: string) =>
  Effect.gen(function* () {
    const db = yield* Database;
    return Boolean(yield* db.first("SELECT 1 FROM email_wishes WHERE email = ?", lower(email)));
  });

/** The settings for /settings. */
export const notificationSettings = (email: string) =>
  Effect.gen(function* () {
    return {
      shareNotifications: shareNotificationsOn()
        ? { slack: !(yield* isShareMuted(email)), wishedForEmail: yield* hasWishedForEmail(email) }
        : null,
    };
  });

// Slack

/** How a share message looks after a click on it. */
type ShareState = "new" | "muted" | "unmuted" | "wished";

const settingsUrl = (place: NapPlace) =>
  `${place.localOrigin || `https://${place.rootDomain}`}/settings`;

export function shareText(notice: ShareNotice) {
  return `${notice.sharerName} shared ${notice.title} with you`;
}

export function shareBlocks(
  notice: ShareNotice | null,
  state: ShareState,
  options: { wished: boolean; settingsUrl: string },
) {
  const blocks: Array<Record<string, unknown>> = [];
  if (notice) {
    const menu = [
      ...(state === "muted" ? [] : [["Mute these", `mute:${notice.slug}`]]),
      ...(options.wished ? [] : [["I'd rather get these by email", `email:${notice.slug}`]]),
    ];
    blocks.push(
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*${esc(notice.sharerName)}* shared *<${notice.napUrl}|${esc(notice.title)}>* with you.`,
        },
        ...(menu.length
          ? {
              accessory: {
                type: "overflow",
                action_id: "share:menu",
                options: menu.map(([text, value]) => ({
                  text: { type: "plain_text", text },
                  value,
                })),
              },
            }
          : {}),
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            style: "primary",
            action_id: "share:open",
            url: notice.napUrl,
            text: { type: "plain_text", text: "Open" },
          },
        ],
      },
    );
  }
  const admin = napConfig.admin || "the admin";
  const settings = `<${options.settingsUrl}|${esc(options.settingsUrl.replace(/^https?:\/\//, ""))}>`;
  if (state === "muted") {
    blocks.push(
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `:zipper_mouth_face: Muted. You won't get these anymore. Turn them back on at ${settings}.`,
          },
        ],
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            action_id: "share:unmute",
            value: notice?.slug ?? "",
            text: { type: "plain_text", text: "Undo" },
          },
        ],
      },
    );
  } else if (state === "unmuted") {
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: ":bell: Back on. Nap tells you when someone shares a nap with you.",
        },
      ],
    });
  } else if (state === "wished") {
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `:email: Noted. _${esc(admin)} plz add email instead of Slack,,,_ Until then they keep coming here; mute them from the ⋯ menu.`,
        },
      ],
    });
  }
  return blocks;
}

const sendToSlack = (email: string, notice: ShareNotice) =>
  Effect.gen(function* () {
    const app = yield* slackApp;
    if (!app) {
      yield* Effect.logWarning("Share notifications go to Slack, but the Slack app is not set up");
      return;
    }
    const userId = yield* slackUserByEmail(app, email);
    if (!userId) return;
    const place = yield* placeFromSettings;
    const posted = yield* callSlack(app, "chat.postMessage", {
      channel: userId,
      text: shareText(notice),
      blocks: shareBlocks(notice, "new", {
        wished: yield* hasWishedForEmail(email),
        settingsUrl: settingsUrl(place),
      }),
      unfurl_links: false,
    });
    if (!posted.ok) yield* logSlackError("chat.postMessage", posted);
  });

export type SlackAction = {
  action_id?: string;
  value?: string;
  selected_option?: { value?: string };
};

export const isShareAction = (action: SlackAction) =>
  action.action_id?.startsWith("share:") === true;

/** A click on a share message: ⋯ → Mute these / I'd rather get these by email, or Undo. */
export const handleShareAction = Effect.fn("handleShareAction")(function* (
  app: SlackApp,
  userId: string,
  action: SlackAction,
  responseUrl: string | undefined,
  place: NapPlace,
) {
  const [what, slug = ""] =
    action.action_id === "share:menu"
      ? splitOnce(action.selected_option?.value ?? "")
      : action.action_id === "share:unmute"
        ? ["unmute", action.value ?? ""]
        : [""];
  if (what !== "mute" && what !== "unmute" && what !== "email") return;

  const respond = (message: Record<string, unknown>) => respondToSlack(responseUrl, message);
  const email = yield* slackUserEmail(app, userId);
  if (!email) {
    return yield* respond({
      response_type: "ephemeral",
      replace_original: false,
      text: `Nap couldn't tell who you are on Slack. Change this at ${settingsUrl(place)} instead.`,
    });
  }

  let state: ShareState;
  if (what === "email") {
    yield* wishForEmail(email);
    state = (yield* isShareMuted(email)) ? "muted" : "wished";
  } else {
    yield* setShareMuted(email, what === "mute");
    state = what === "mute" ? "muted" : "unmuted";
  }
  yield* Effect.logInfo("Share notification setting changed from Slack").pipe(
    Effect.annotateLogs({ what }),
  );

  const notice = yield* loadNotice(slug, email, place);
  yield* respond({
    replace_original: true,
    text: notice ? shareText(notice) : "Share notifications",
    blocks: shareBlocks(notice, state, {
      wished: yield* hasWishedForEmail(email),
      settingsUrl: settingsUrl(place),
    }),
  });
});

function splitOnce(value: string): [string, string] {
  const at = value.indexOf(":");
  return at < 0 ? [value, ""] : [value.slice(0, at), value.slice(at + 1)];
}

/** The share message this person got for this nap, drawn again from the database. */
const loadNotice = (slug: string, email: string, place: NapPlace) =>
  Effect.gen(function* () {
    if (!slug) return null;
    const db = yield* Database;
    const row = yield* db.first<{ slug: string; kind: NapKind; title: string; sharer: string }>(
      `SELECT s.slug, s.kind, s.title, n.shared_by_email AS sharer
       FROM share_notices n JOIN sites s ON s.slug = n.site_slug
       WHERE n.site_slug = ? AND n.email = ?`,
      slug,
      lower(email),
    );
    if (!row) return null;
    return {
      slug: row.slug,
      title: row.title,
      napUrl: napUrl(row, place),
      sharerName: row.sharer ? yield* nameOf(row.sharer) : "Someone",
    } satisfies ShareNotice;
  });
