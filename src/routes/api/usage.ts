import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";
import { EXTENSIONS } from "~/lib/extension-registry";
import { RANGES, usageReport } from "~/lib/extension-usage";
import { signedIn } from "~/lib/nap-server";
import { json, noStore } from "~/server/http";
import { route } from "~/server/route";

/**
 * GET /api/usage?days=1|7|30 — what the deployment's extensions did for each nap
 * (extension-usage.ts): requests, calls to the services behind them, cost, and the busiest
 * hours. Everyone signed in; naps they cannot open show only who owns them.
 */
export const Route = createFileRoute("/api/usage")({
  server: {
    handlers: {
      GET: ({ request }) =>
        route(
          Effect.gen(function* () {
            const identity = yield* signedIn(request);
            const asked = Number(new URL(request.url).searchParams.get("days"));
            const days = (RANGES as ReadonlyArray<number>).includes(asked) ? asked : 7;
            const report = yield* usageReport(EXTENSIONS, identity.email, days);
            return json(report, { headers: noStore });
          }),
        ),
    },
  },
});
