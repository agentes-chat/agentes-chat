import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { alertsFixture } from "../../test/alerts-fixture";
import { seedState } from "../../test/fake-api";
import { ENG_ID, ORG_ID, screen } from "../app";
import { externalAnswering } from "./external-working";

const meta = {
  title: "Web/Chat/Alerts",
  parameters: {
    covers: {
      route: "/org/$orgId/c/$channelId",
      files: ["components/Alerts.tsx", "components/Sidebar.tsx", "pages/ChannelPage.tsx"],
    },
  },
} satisfies Meta;
export default meta;
function alerts(button?: string, next?: string, external = false) {
  const state = seedState();
  if (external) externalAnswering(state, "m-1");
  return screen(`/org/${ORG_ID}/c/${ENG_ID}`, {
    state,
    prepare: (api) => alertsFixture(api, state),
    play: async () => {
      const page = within(document.body);
      await page.findByText("RDS CPU high");
      if (button) await userEvent.click(await page.findByRole("button", { name: button }));
      if (next) await userEvent.click(await page.findByRole("button", { name: next }));
    },
  });
}
export const Board: StoryObj = alerts();
export const Detail: StoryObj = alerts("RDS CPU high");
export const SidebarOpen: StoryObj = alerts("Alerts");
export const Rules: StoryObj = alerts("Alert rules", "Add rule");
/** An external agent answering in an alert's thread, in the panel over the list (ADR 0281 §6). */
export const ExternalAnswering: StoryObj = alerts("RDS CPU high", undefined, true);
