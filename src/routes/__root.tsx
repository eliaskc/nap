/// <reference types="vite/client" />
import { HeadContent, Outlet, Scripts, createRootRoute } from "@tanstack/react-router";
import { MotionConfig } from "motion/react";
import * as React from "react";
import { ThemeProvider } from "~/components/theme-provider";
import { DefaultCatchBoundary } from "~/components/DefaultCatchBoundary";
import { NotFound } from "~/components/NotFound";
import appCss from "~/styles/app.css?url";
import { iconUrl } from "~/lib/icons";
import { seo } from "~/utils/seo";
import { NAP_NAME, napConfig } from "~/nap.config";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      ...seo({
        title: NAP_NAME,
        description: `Drag, drop, and share naps: internal pages and tools at ${napConfig.orgName}.`,
      }),
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      {
        rel: "icon",
        type: "image/svg+xml",
        href: iconUrl(import.meta.env.DEV ? "favicon-dev.svg" : "favicon.svg"),
      },
      { rel: "icon", type: "image/png", sizes: "32x32", href: iconUrl("favicon-32x32.png") },
      { rel: "apple-touch-icon", href: iconUrl("apple-touch-icon.png") },
      { rel: "manifest", href: "/site.webmanifest" },
    ],
  }),
  errorComponent: DefaultCatchBoundary,
  notFoundComponent: () => <NotFound />,
  component: Outlet,
  shellComponent: RootDocument,
});

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        <ThemeProvider defaultTheme="system" storageKey="nap-theme">
          {/* Motion animations follow the system's reduce-motion setting. */}
          <MotionConfig reducedMotion="user">{children}</MotionConfig>
        </ThemeProvider>
        <Scripts />
      </body>
    </html>
  );
}
