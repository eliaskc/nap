import { Effect } from "effect";
import { Settings, type SlackApp } from "~/server/platform";

/**
 * The Nap Slack app's Web API, shared by access requests (access-slack.ts) and share
 * notifications (share-notifications.ts). The app needs the bot scopes chat:write, users:read,
 * and users:read.email; people are found by the email they sign in to Nap with.
 */

export type SlackResponse = { ok: boolean; error?: string; [key: string]: unknown };

/** The Slack app, or null when the deployment has none. */
export const slackApp = Effect.gen(function* () {
  return (yield* Settings).slack;
});

/** One Slack Web API call. Never fails: a network error is `{ ok: false }`. */
export const callSlack = (
  app: SlackApp,
  method: string,
  params: Record<string, unknown>,
  /** users.* methods take form fields, not JSON. */
  form = false,
) =>
  Effect.promise(async (): Promise<SlackResponse> => {
    try {
      const response = await fetch(`https://slack.com/api/${method}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${app.botToken}`,
          "content-type": form
            ? "application/x-www-form-urlencoded"
            : "application/json; charset=utf-8",
        },
        body: form
          ? new URLSearchParams(params as Record<string, string>).toString()
          : JSON.stringify(params),
      });
      return (await response.json()) as SlackResponse;
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

export const logSlackError = (what: string, response: SlackResponse) =>
  Effect.logWarning(`Slack ${what} failed`).pipe(
    Effect.annotateLogs({ error: response.error ?? "unknown" }),
  );

/** Slack's mrkdwn: these three must be escaped in text. */
export const esc = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The Slack user with this email, or null (logged) when Slack has nobody by it. */
export const slackUserByEmail = (app: SlackApp, email: string) =>
  Effect.gen(function* () {
    const user = yield* callSlack(app, "users.lookupByEmail", { email }, true);
    const userId = (user.user as { id?: string } | undefined)?.id;
    if (!user.ok || !userId) {
      yield* logSlackError("users.lookupByEmail", user);
      return null;
    }
    return userId;
  });

/** The email of the Slack user who clicked, or "" (logged) when Slack does not say. */
export const slackUserEmail = (app: SlackApp, userId: string) =>
  Effect.gen(function* () {
    const info = yield* callSlack(app, "users.info", { user: userId }, true);
    const email = (info.user as { profile?: { email?: string } } | undefined)?.profile?.email;
    if (!info.ok || !email) {
      yield* logSlackError("users.info", info);
      return "";
    }
    return email;
  });

/** Answers a click through the message's response URL, which needs no token. */
export const respondToSlack = (responseUrl: string | undefined, message: Record<string, unknown>) =>
  responseUrl?.startsWith("https://hooks.slack.com/")
    ? Effect.promise(() =>
        fetch(responseUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(message),
        }).catch(() => undefined),
      ).pipe(Effect.asVoid)
    : Effect.void;
