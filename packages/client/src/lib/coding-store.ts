import { type CodingAppId, codingAppIds, codingApps } from "@agenteschat/providers/coding";
import type { TFunction } from "i18next";
import type { ComputerDevice, CustomServer } from "../api/types";
import type { StoreSearchDoc } from "./store-search";

const storeWords = {
  t3: { description: "coding.storeT3", alias: "t3code" },
  orca: { description: "coding.storeOrca", alias: "orca-ide" },
} as const satisfies Record<CodingAppId, { description: string; alias: string }>;

/** Store keys are separate from connector ids. The same app can have several connections or computers. */
export const codingStoreApps = codingAppIds.map((provider) => ({
  ...codingApps[provider],
  id: `coding:${provider}`,
  provider,
  category: "dev" as const,
  description: storeWords[provider].description,
}));
export type CodingStoreApp = (typeof codingStoreApps)[number];
export const codingStoreApp = (id: string) => codingStoreApps.find((app) => app.id === id);

export function codingStoreSearch(t: TFunction, app: CodingStoreApp): StoreSearchDoc {
  return {
    name: app.label,
    aliases: [app.provider, storeWords[app.provider].alias, "coding", t("coding.section")],
    category: t("connectors.category.dev"),
    description: t(app.description),
  };
}

/** Match the team's existing MCP accounts by their advertised tool, even after a rename.
 * Discovery grants no access. The engine checks all grants when an agent uses the account. */
export function isT3Server(server: CustomServer): boolean {
  return !server.ownerUserId && server.tools.some((tool) => tool.name === "t3_thread_launch");
}
export const t3Servers = (servers: readonly CustomServer[]) => servers.filter(isT3Server);

/** On Linux, `orca` alone is the screen reader. Pairing a computer alone doesn't connect the IDE. */
export function orcaDevices(devices: readonly ComputerDevice[]) {
  return devices.filter((device) => {
    if (!device.mayUse || !device.commandsAllowed) return false;
    if (device.os === "darwin") return Boolean(device.toolchains.orca);
    return device.os === "linux" && Boolean(device.toolchains["orca-ide"]);
  });
}
