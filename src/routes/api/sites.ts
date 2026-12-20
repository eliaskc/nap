import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";
import { isSameEmail } from "~/lib/site-access";
import { listSites, signedIn } from "~/lib/nap-server";
import { liveSealed, networkRule } from "~/lib/network";
import { json } from "~/server/http";
import { route } from "~/server/route";

export const Route = createFileRoute("/api/sites")({
  server: {
    handlers: {
      GET: ({ request }) =>
        route(
          Effect.gen(function* () {
            const identity = yield* signedIn(request);
            const sites = yield* listSites(identity);
            // With the network rule, owners see which of their naps in the frame are sealed.
            const withSealed = yield* Effect.forEach(
              sites,
              (site) =>
                networkRule() &&
                site.kind === "artifact" &&
                site.currentVersion &&
                isSameEmail(site.createdByEmail, identity.email)
                  ? // Only a label: a nap.json that cannot be read shows none.
                    liveSealed(site.slug, site.kind, site.currentVersion).pipe(
                      Effect.map((sealed) => ({ ...site, sealed: sealed === true })),
                    )
                  : Effect.succeed(site),
              { concurrency: 8 },
            );
            return json({ sites: withSealed, now: new Date().toISOString() });
          }),
        ),
    },
  },
});
