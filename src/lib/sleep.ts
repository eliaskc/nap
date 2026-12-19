import { Effect } from "effect";
import { idleDays, napConfig } from "../../nap.config.ts";
import { Database } from "~/server/database";

// Local HTTP suites choose a policy independently of the checkout's instance.
const testWake = import.meta.env?.DEV && import.meta.env.VITE_NAP_TEST_WAKE;
export const sleep: typeof napConfig.sleep =
  testWake === "off"
    ? { days: 0 }
    : testWake === "viewers" || testWake === "editors"
      ? { wake: testWake }
      : napConfig.sleep;
export const sleepDays = idleDays(sleep);
export const lastActive = "coalesce(sites.last_active_at, sites.created_at)";
export const ACTIVITY_INTERVAL_HOURS = 3;
const hour = 3600000;

export function asleep(lastActiveAt: string, days = sleepDays, now = Date.now()) {
  return days > 0 && Date.parse(lastActiveAt) < now - days * 24 * hour;
}

/** Only after access and sleep checks. Skip even the query on hot paths; concurrent requests
 * that saw the same old stamp race on the conditional update, so just one writes. */
export const recordActivity = Effect.fn("recordActivity")(function* (
  slug: string,
  lastActiveAt: string,
) {
  const now = Date.now();
  if (sleepDays <= 0 || Date.parse(lastActiveAt) > now - ACTIVITY_INTERVAL_HOURS * hour) return;
  const db = yield* Database;
  yield* db.run(
    `UPDATE sites SET last_active_at = ? WHERE slug = ? AND ${lastActive} = ?`,
    new Date(now).toISOString(),
    slug,
    lastActiveAt,
  );
});

/** Part of the same UPDATE as the new live version. Keep the last wake across later publishes. */
export function publishActivity(emailParameter: string) {
  const now = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
  const idle =
    sleepDays > 0
      ? `${lastActive} < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${sleepDays} days')`
      : "0";
  return `last_active_at = ${now},
          woken_at = CASE WHEN ${idle} THEN ${now} ELSE woken_at END,
          woken_by_email = CASE WHEN ${idle} THEN ${emailParameter} ELSE woken_by_email END`;
}
