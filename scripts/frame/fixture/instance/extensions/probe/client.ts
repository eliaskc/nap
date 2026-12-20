import type { NapExtensionClient } from "../../../../../../nap.extension.ts";

export default ((kit) => ({ get: (path: string) => kit.json(path) })) satisfies NapExtensionClient;
