import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";
import { signedIn } from "~/lib/nap-server";
import {
  notificationSettings,
  setShareMuted,
  shareNotificationsOn,
} from "~/lib/share-notifications";
import {
  failNoStore,
  json,
  noStore,
  readJsonObject,
  requireJsonBody,
  requireSameSite,
} from "~/server/http";
import { route } from "~/server/route";

/**
 * The /settings page.
 * GET /api/settings — `{ shareNotifications: { slack, wishedForEmail } | null }`, null when the
 * instance has no share notifications.
 * POST /api/settings — `{ shareSlack: boolean }` turns share notifications on or off.
 */
export const Route = createFileRoute("/api/settings")({
  server: {
    handlers: {
      GET: ({ request }) =>
        route(
          Effect.gen(function* () {
            const identity = yield* signedIn(request);
            return json(yield* notificationSettings(identity.email), { headers: noStore });
          }),
        ),
      POST: ({ request }) =>
        route(
          Effect.gen(function* () {
            yield* requireSameSite(request);
            yield* requireJsonBody(request);
            const identity = yield* signedIn(request);
            const body = yield* readJsonObject(request);
            if (typeof body.shareSlack !== "boolean") {
              return yield* failNoStore(400, "shareSlack must be true or false");
            }
            if (!shareNotificationsOn())
              return yield* failNoStore(404, "Share notifications are off");
            yield* setShareMuted(identity.email, !body.shareSlack);
            return json(yield* notificationSettings(identity.email), { headers: noStore });
          }),
        ),
    },
  },
});
