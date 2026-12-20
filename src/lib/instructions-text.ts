import { fillDeploymentText } from "./deployment-text.ts";
import { idleDays, type NapConfig } from "../../nap.config.ts";

/** Topics that only some deployments have, by the setting that turns them on. */
export const OPTIONAL_TOPICS: Record<string, (config: NapConfig) => boolean> = {
  apps: (config) => Boolean(config.apps),
  notifications: (config) => config.notifications === true,
};

/**
 * Fills in one instructions page for a deployment. Text between <!-- if <flag> --> and
 * <!-- /if --> shows only when the flag is on (with <!-- if !<flag> -->, only when it
 * is off): "apps" when apps are on, "avatars", "channelServers", "ios", "android", and "remarkable" for
 * the platforms it has, and "private" or "everyone" for the default access.
 * {{extensionTopics}} on a line of its own becomes the deployment's extension topics and the
 * instance's own topics (`api: false`: not a nap.<name>).
 */
export function renderInstructions(
  text: string,
  config: NapConfig,
  rootDomain = config.rootDomain,
  extensionTopics: ReadonlyArray<{ name: string; summary: string; api?: boolean }> = [],
) {
  const flags: Record<string, boolean> = {
    network: Boolean(config.network),
    sleep: idleDays(config.sleep) > 0,
    apps: Boolean(config.apps),
    notifications: config.notifications === true,
    channelServers: config.channelServers === true,
    avatars: config.avatars === true,
    ios: Boolean(config.apps?.ios),
    android: Boolean(config.apps?.android),
    remarkable: Boolean(config.apps?.remarkable),
    private: config.defaultAccess === "private",
    everyone: config.defaultAccess === "everyone",
  };
  const shown = text.replace(
    /<!-- if (!?)(\w+) -->\n([\s\S]*?)<!-- \/if -->\n/g,
    (_, not: string, flag: string, inner: string) => {
      if (!(flag in flags)) throw new Error(`Unknown instructions flag: ${flag}`);
      return flags[flag] !== Boolean(not) ? inner : "";
    },
  );
  const topics = extensionTopics
    .map((topic) =>
      topic.api === false
        ? `- \`${topic.name}\`: ${topic.summary.replace(/\.$/, "")}.\n`
        : `- \`${topic.name}\`: ${topic.summary} (\`nap.${topic.name}\`).\n`,
    )
    .join("");
  const withTopics = shown.replace(/^\{\{extensionTopics\}\}\n/m, topics);
  return fillDeploymentText(withTopics.replace(/\n{3,}/g, "\n\n"), {
    ...config,
    rootDomain,
  })
    .replaceAll("{{networkHosts}}", config.network?.allow?.join(", ") || "none")
    .replaceAll("{{sleepDays}}", String(idleDays(config.sleep)))
    .replaceAll("{{napApp}}", config.apps?.app ?? "");
}
