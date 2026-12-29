import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ORG_ID, screen } from "../app";

const meta = {
  title: "Web/Work/Projects",
  parameters: { covers: { route: "/org/$orgId/projects", files: ["pages/ProjectsPage.tsx"] } },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/projects`;
const page = () => within(document.body);

/** One running, one with every task done, one archived. */
const withProjects: NonNullable<Parameters<typeof screen>[1]>["prepare"] = async (api) => {
  const make = (input: Parameters<typeof api.issues.createProject>[1]) => api.issues.createProject(ORG_ID, input);
  const clinic = await make({
    name: "Clinic app",
    color: "teal",
    description: "Booking and follow-up reminders for patients.",
    githubRepo: "acme/clinic",
  });
  const bakery = await make({ name: "Bakery site", color: "amber" });
  const old = await make({ name: "Acme 2025", color: "graphite", githubRepo: "acme/old-site" });
  const tasks = await api.issues.list(ORG_ID, {});
  const put = async (number: number, patch: { projectId?: string; status?: "done" }) => {
    const task = tasks.find((i) => i.number === number);
    if (task) await api.issues.update(ORG_ID, task.id, patch);
  };
  await put(131, { projectId: clinic.id });
  await put(132, { projectId: bakery.id, status: "done" });
  await api.issues.updateProject(ORG_ID, old.id, { archived: true });
};

export const List: StoryObj = screen(path, { prepare: withProjects });

/** No project yet: what they are for, and the way to the first. */
export const Empty: StoryObj = screen(path);

export const NewProjectDialog: StoryObj = screen(path, {
  play: async () => {
    const [button] = await page().findAllByRole("button", { name: "New project" }, { timeout: 5000 });
    await userEvent.click(button as HTMLElement);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});
