import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { seedDm } from "../../test/fake-api";
import { ADA_ID, ORG_ID, screen } from "../app";

const meta = {
  title: "Web/Chat/Agent DM context commands",
  parameters: {
    covers: { route: "/org/$orgId/dm/agent/$agentId", files: ["pages/ChannelPage.tsx"] },
  },
} satisfies Meta;
export default meta;

const sample = "The demo is Friday. Use the blue prototype and keep the walkthrough under five minutes.";
const dm = `/org/${ORG_ID}/dm/agent/${ADA_ID}`;
const state: NonNullable<Parameters<typeof screen>[1]>["state"] = (s) => {
  seedDm(s, { type: "agent", id: ADA_ID }, { ago: 5, body: sample });
  return s;
};
const page = () => within(document.body);
const openCommands = async () => {
  const box = await page().findByRole("combobox", { name: "Message Ada" }, { timeout: 5000 });
  await userEvent.type(box, "/");
};

export const CommandMenu: StoryObj = screen(dm, {
  state,
  play: async () => {
    await openCommands();
    await waitFor(() => {
      expect(page().getByRole("option", { name: /\/compact/ })).toBeVisible();
      expect(page().getByRole("option", { name: /\/clear/ })).toBeVisible();
    });
  },
});

async function runCommand(action: RegExp, feedback: string) {
  await openCommands();
  const option = await page().findByRole("option", { name: action });
  await waitFor(() => expect(option).toBeVisible());
  await userEvent.click(option);
  await waitFor(() => {
    expect(page().getByText(feedback)).toBeVisible();
    expect(page().getByText(sample)).toBeVisible();
  });
}

export const Compacted: StoryObj = screen(dm, {
  state,
  play: () => runCommand(/\/compact/, "Conversation context compacted."),
});

export const Cleared: StoryObj = screen(dm, {
  state,
  play: () => runCommand(/\/clear/, "Conversation context cleared."),
});
