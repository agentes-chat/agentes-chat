import type { Meta, StoryObj } from "@storybook/react-vite";
import { ORG_ID } from "../app";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/CaptchaRecovery",
  parameters: { covers: { route: "/org/$orgId/settings/$section", files: ["components/CaptchaSettings.tsx"] } },
} satisfies Meta;
export default meta;

/** Automatic recovery on for HTTPS sites, with the monthly allowance and no attempts yet. */
export const DefaultOn: StoryObj = { ...settingsScreen(`/org/${ORG_ID}/settings/captcha`), tags: ["long-text"] };
