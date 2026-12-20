import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";
import { isSameEmail } from "~/lib/site-access";
import { listSites, signedIn } from "~/lib/nap-server";
import { isSealed, network } from "~/lib/network";
import { siteManifest } from "~/lib/site-manifest";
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
                network &&
                site.kind === "artifact" &&
                isSameEmail(site.createdByEmail, identity.email)
                  ? siteManifest(site.slug, site.currentVersion).pipe(
                      Effect.flatMap((manifest) => isSealed(site.slug, site.kind, manifest)),
                      Effect.map((sealed) => ({ ...site, sealed })),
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
