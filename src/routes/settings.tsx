import { Switch } from "@base-ui/react/switch";
import { createFileRoute } from "@tanstack/react-router";
import { ArrowLeftIcon, BellIcon } from "lucide-react";
import * as React from "react";
import { NAP_NAME } from "~/nap.config";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Skeleton } from "~/components/ui/skeleton";

/**
 * /settings: your notification settings. Share notifications on Slack link here from the message
 * that mutes them, so people can turn them back on.
 */
export const Route = createFileRoute("/settings")({
  head: () => ({ meta: [{ title: `Settings · ${NAP_NAME}` }] }),
  component: SettingsPage,
});

type Settings = {
  shareNotifications: { slack: boolean; wishedForEmail: boolean } | null;
};

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; settings: Settings };

async function readSettings(response: Response) {
  const body = (await response.json().catch(() => ({}))) as Partial<Settings> & {
    error?: string;
  };
  if (!response.ok) throw new Error(body.error ?? "Something went wrong");
  return { shareNotifications: body.shareNotifications ?? null } satisfies Settings;
}

function SettingsPage() {
  const [state, setState] = React.useState<State>({ kind: "loading" });
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    let cancelled = false;
    fetch("/api/settings")
      .then(readSettings)
      .then((settings) => !cancelled && setState({ kind: "ready", settings }))
      .catch(
        (caught: unknown) =>
          !cancelled &&
          setState({
            kind: "error",
            message: caught instanceof Error ? caught.message : "Something went wrong",
          }),
      );
    return () => {
      cancelled = true;
    };
  }, []);

  async function setShareSlack(on: boolean) {
    setSaving(true);
    setError("");
    try {
      const settings = await readSettings(
        await fetch("/api/settings", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ shareSlack: on }),
        }),
      );
      setState({ kind: "ready", settings });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Something went wrong");
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-5 text-foreground">
      <div className="flex w-full max-w-md flex-col gap-3">
        <a
          href="/"
          className="inline-flex items-center gap-1.5 self-start text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon className="size-4" />
          Back to {NAP_NAME}
        </a>
        <Card>
          <CardHeader>
            <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-muted">
              <BellIcon />
            </div>
            <CardTitle>Notifications</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {state.kind === "loading" && <Skeleton className="h-12" />}
            {state.kind === "error" && <p className="text-sm text-destructive">{state.message}</p>}
            {state.kind === "ready" && !state.settings.shareNotifications && (
              <CardDescription>Nothing to set here yet.</CardDescription>
            )}
            {state.kind === "ready" && state.settings.shareNotifications && (
              <label className="flex cursor-pointer items-start justify-between gap-4">
                <span className="flex flex-col gap-0.5">
                  <span className="text-sm font-medium">Shared with you</span>
                  <span className="text-sm text-muted-foreground">
                    A Slack message when someone shares a nap with you.
                    {state.settings.shareNotifications.wishedForEmail &&
                      " You asked for email instead; it's on the list."}
                  </span>
                </span>
                <Switch.Root
                  checked={state.settings.shareNotifications.slack}
                  disabled={saving}
                  onCheckedChange={(checked) => void setShareSlack(checked)}
                  className="relative mt-0.5 inline-flex h-6 w-10 shrink-0 items-center rounded-full bg-muted p-0.5 ring-1 ring-foreground/10 transition-colors data-[checked]:bg-foreground data-[disabled]:opacity-60"
                >
                  <Switch.Thumb className="size-5 rounded-full bg-background shadow-sm transition-transform data-[checked]:translate-x-4" />
                </Switch.Root>
              </label>
            )}
            {error && <p className="text-sm text-destructive">{error}</p>}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
