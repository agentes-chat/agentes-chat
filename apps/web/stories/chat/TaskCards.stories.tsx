import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { ENG_ID, ORG_ID, screen, storyI18n } from "../app";
import { handedTasks } from "./handed-tasks";
import { takenTask } from "./taken-task";

const meta = {
  title: "Web/Chat/Task cards",
  parameters: {
    covers: {
      route: "/org/$orgId/c/$channelId",
      files: ["components/BackgroundWork.tsx", "components/IssueWork.tsx"],
    },
  },
  tags: ["long-text", "phone-widths"],
} satisfies Meta;
export default meta;

const inEng = `/org/${ORG_ID}/c/${ENG_ID}`;
const cards = (tones: string[]) =>
  waitFor(
    () =>
      expect([...document.querySelectorAll<HTMLElement>(".task-card .work-card")].map((c) => c.dataset.tone)).toEqual(
        tones,
      ),
    { timeout: 5000 },
  );

/** Ada took a request as a task: how it goes, what she last said and the one way in. */
export const AtWork: StoryObj = screen(inEng, {
  ...takenTask(),
  play: async (context) => {
    await cards(["working"]);
    const card = document.querySelector<HTMLElement>(".task-card") as HTMLElement;
    await expect(
      within(card).getByRole("button", { name: storyI18n(context).t("work.openConversation") }),
    ).toBeVisible();
  },
});

/** The same card once the task is done: how long it took, the answer and the way to it. */
export const Finished: StoryObj = screen(inEng, { ...takenTask({ done: true }), play: () => cards(["done"]) });

/** Three tasks Lodi handed on in one reply: at work, waiting on you and done. */
export const HandedOn: StoryObj = screen(inEng, {
  ...handedTasks(),
  play: () => cards(["working", "waiting", "done"]),
});
