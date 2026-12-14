import type { Meta, StoryObj } from "@storybook/react-vite";
import { withChannelOverview } from "../../test/channels-fixture";
import { ORG_ID } from "../app";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Channels",
  parameters: {
    covers: { route: "/org/$orgId/settings/$section", files: ["components/channels/ChannelsSettings.tsx"] },
  },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/settings/channels`;

/** Settings › Channels (ADR 0309) for the workspace's owner: one channel of each kind, a private one they're not in. */
export const Channels: StoryObj = { ...settingsScreen(path, { state: withChannelOverview }), tags: ["long-text"] };
