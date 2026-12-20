import { extensions } from "virtual:nap-extensions-client";
import type { NapExtensionKit } from "../../nap.extension.ts";
import { NapError } from "./errors";
import { napPath } from "./paths";

/** Said once per page, for the author: viewers see the usual <nap-locked>. */
let toldUnsealed = false;

/**
 * The deployment's extensions (nap.extension.ts): each client.ts gets a kit for its own
 * /_nap/ext/<name>/ endpoints and returns what pages get as nap.<name>.
 */
export function extensionApis(): Record<string, object> {
  const apis: Record<string, object> = {};
  for (const [name, client] of extensions) {
    const prefix = "ext/" + name + "/";
    const request = (path: string, init?: RequestInit) =>
      fetch(napPath(prefix + path.replace(/^\/+/, "")), init);
    const kit: NapExtensionKit = {
      request,
      async json<T>(path: string, init?: RequestInit) {
        const response = await request(path, init);
        const result = (await response.json().catch(() => ({}))) as {
          error?: string;
          locked?: unknown;
          code?: unknown;
        };
        if (!response.ok) {
          const error = new NapError(result.error || "nap." + name + " failed", response.status);
          // { error, locked: "<group>" }: not broken, but not for this viewer (<nap-locked>).
          if (typeof result.locked === "string") error.locked = result.locked;
          if (result.code === "unsealed" && !toldUnsealed) {
            toldUnsealed = true;
            console.warn(
              'This nap is not sealed, so it cannot show data that is limited to a group. Add "sealed": true to nap.json.',
            );
          }
          throw error;
        }
        return result as T;
      },
      NapError,
    };
    try {
      apis[name] = Object.freeze(client(kit));
    } catch (error) {
      console.error("nap." + name + " did not load", error);
    }
  }
  return apis;
}
