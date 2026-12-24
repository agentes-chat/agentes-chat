import type { Meta, StoryObj } from "@storybook/react-vite";
import { ORG_ID } from "../app";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Voice",
  parameters: { covers: { route: "/org/$orgId/settings/$section" } },
} satisfies Meta;
export default meta;

/** Settings › Voice, which only a self-hosted server has, as the workspace's owner sees it. */
export const Voice: StoryObj = {
  ...settingsScreen(`/org/${ORG_ID}/settings/voice`, { state: { edition: "selfhost" } }),
  tags: ["long-text"],
};
