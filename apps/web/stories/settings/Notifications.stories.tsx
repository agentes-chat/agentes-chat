import type { ApiClient, NoticeFrom } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";
import { ADMIN_ROLE_ID, ATLAS_ID } from "../../test/fake-api";
import { ORG_ID, storyI18n } from "../app";
import { dialogOpen, press } from "../plays";
import { settingsScreen } from "./page";

const meta = {
  title: "Web/Settings/Notifications",
  parameters: {
    covers: {
      route: "/org/$orgId/settings/$section",
      files: ["components/NoticePrefs.tsx", "components/NoticeFromDialog.tsx"],
    },
  },
} satisfies Meta;
export default meta;

const PATH = `/org/${ORG_ID}/settings/notifications`;

/** Settings › Notifications, as the workspace's owner sees it. */
export const Notifications: StoryObj = { ...settingsScreen(PATH), tags: ["long-text"] };

const from: NoticeFrom = {
  allPeople: false,
  allAgents: false,
  roleIds: [ADMIN_ROLE_ID],
  userIds: ["u-joao"],
  agentIds: [ATLAS_ID],
};
const picked = async (api: ApiClient) => void (await api.notifications.setPrefFrom(ORG_ID, from));

/** Only the ones picked by name: the row under the levels says who. */
export const Selected: StoryObj = {
  ...settingsScreen(PATH, { prepare: picked }),
  tags: ["long-text"],
};

/** Who they are, opened from that row. */
export const SelectedDialog: StoryObj = {
  ...settingsScreen(PATH, {
    prepare: picked,
    play: async (context) => {
      const { t } = storyI18n(context);
      await press(new RegExp(t("noticePrefs.from.title")));
      await dialogOpen();
    },
  }),
  tags: ["long-text"],
};

/** The level picked for the first time: nobody yet, and the list to add them from. */
export const SelectedFirstTime: StoryObj = settingsScreen(PATH, {
  play: async (context) => {
    const { t } = storyI18n(context);
    await press(new RegExp(t("noticePrefs.level.chosen")), "radio");
    const body = within(document.body);
    await userEvent.click(await body.findByRole("combobox", { name: t("noticePrefs.from.add") }));
    await body.findByRole("option", { name: new RegExp(t("noticePrefs.from.allAgents")) });
  },
});
