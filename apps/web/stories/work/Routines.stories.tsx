import type { ApiClient, RoutineRun, RoutineScript } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { meWithRole } from "../../test/fake-api";
import { FAKE_ROUTINE_SCRIPT, FAKE_ROUTINE_SCRIPT_TOOLS, routineRun } from "../../test/fakes/planning";
import { ORG_ID, screen } from "../app";

const meta = {
  title: "Web/Work/Routines",
  parameters: { covers: { route: "/org/$orgId/routines", files: ["pages/RoutinesPage.tsx"] } },
} satisfies Meta;
export default meta;

const path = `/org/${ORG_ID}/routines`;
const page = () => within(document.body);

/** Scheduled, event-driven and paused routines in one list. */
export const List: StoryObj = screen(path);

/**
 * A member whose roles give no extra rights, on routines others made: no New routine, and each row read only (no
 * switch, no Run now), as the server says with `canManage`.
 */
export const MemberWithoutExtraRights: StoryObj = screen(path, {
  state: (s) => {
    meWithRole(s, []);
    return s;
  },
  prepare: (api) => {
    const list = api.routines.list;
    api.routines.list = async (orgId) => (await list(orgId)).map((r) => ({ ...r, canManage: false }));
  },
});

export const NewRoutineDialog: StoryObj = screen(path, {
  play: async () => {
    const [button] = await page().findAllByRole("button", { name: "New routine" }, { timeout: 5000 });
    await userEvent.click(button as HTMLElement);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** A row opened: its details, with the Runs tab beside them. */
export const RoutineDetails: StoryObj = screen(path, {
  play: async () => {
    const row = await page().findByText("Weekly summary", {}, { timeout: 5000 });
    await userEvent.click(row);
    await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  },
});

/** The routine a script took over in these stories: it fires every weekday, the kind a script does (ADR 0311). */
const SCRIPTED = "Today's Sentry errors";

/**
 * "Today's Sentry errors" with a script (ADR 0311): its view on the routine, its code, and, when given, its runs in
 * place of the fake's.
 */
const scripted =
  (over: Partial<RoutineScript> = {}, ownRuns?: RoutineRun[]) =>
  (api: ApiClient) => {
    const script: RoutineScript = {
      id: "rs-sentry",
      status: "active",
      summary: "Says which Sentry errors are new today, and stays quiet when none are.",
      agreements: 3,
      needed: 3,
      finished: 12,
      escalated: 1,
      createdAt: "2026-09-21T12:00:00Z",
      promotedAt: "2026-09-25T12:00:00Z",
      lastRunAt: "2026-10-13T21:00:00Z",
      retired: null,
      ...over,
    };
    const { list, runs } = api.routines;
    api.routines.list = async (orgId) => (await list(orgId)).map((r) => (r.name === SCRIPTED ? { ...r, script } : r));
    api.routines.runs = async (orgId, id) => {
      const mine = (await list(orgId)).find((r) => r.name === SCRIPTED);
      return ownRuns && id === mine?.id ? ownRuns : runs(orgId, id);
    };
    api.routines.script = async () => ({ ...script, code: FAKE_ROUTINE_SCRIPT, tools: FAKE_ROUTINE_SCRIPT_TOOLS });
  };

/** Its details opened, then what `then` opens in them. */
const openScripted = (then?: () => Promise<void>) => async () => {
  await userEvent.click(await page().findByText(SCRIPTED, {}, { timeout: 5000 }));
  await expect(await page().findByRole("dialog", {}, { timeout: 5000 })).toBeVisible();
  await then?.();
};
const scriptCovers = {
  covers: { route: "/org/$orgId/routines", files: ["pages/RoutinesPage.tsx", "components/RoutineScript.tsx"] },
};

/** A routine its script does without AI: since when, what it did alone and handed over, its code and the way back. */
export const RoutineRunsAsScript: StoryObj = {
  ...screen(path, { prepare: scripted(), play: openScripted() }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** A script tested beside its agent: how many runs matched so far, and Stop the test. */
export const RoutineTestingAScript: StoryObj = {
  ...screen(path, {
    prepare: scripted({ status: "shadow", agreements: 1, finished: 0, escalated: 0, promotedAt: null }),
    play: openScripted(),
  }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** The script's code, with what it does in its agent's words and the reads it names. */
export const RoutineScriptCode: StoryObj = {
  ...screen(path, {
    prepare: scripted(),
    play: openScripted(async () => {
      await userEvent.click(await page().findByRole("button", { name: "See the script" }, { timeout: 5000 }));
      await expect(
        await page().findByRole("dialog", { name: `Script of “${SCRIPTED}”` }, { timeout: 5000 }),
      ).toBeVisible();
    }),
  }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** Back to the agent, asked once. */
export const RoutineScriptBackToAgent: StoryObj = {
  ...screen(path, {
    prepare: scripted(),
    play: openScripted(async () => {
      await userEvent.click(await page().findByRole("button", { name: "Back to the agent" }, { timeout: 5000 }));
      await expect(
        await page().findByRole("dialog", { name: `Send “${SCRIPTED}” back to its agent?` }, { timeout: 5000 }),
      ).toBeVisible();
    }),
  }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};

/** Its runs, newest first: done by the script without AI, handed to the agent, tested beside it, before it. */
const SCRIPT_RUNS: RoutineRun[] = [
  {
    ...routineRun({ at: "2026-10-13T21:00:00Z", status: "silent", summary: "4 open, none new" }),
    script: { mode: "active", outcome: "silent" },
  },
  {
    ...routineRun({
      at: "2026-10-12T21:00:00Z",
      status: "reported",
      summary: "New errors today:\n- TypeError in checkout",
    }),
    script: { mode: "active", outcome: "report" },
  },
  {
    ...routineRun({ at: "2026-10-09T21:00:00Z", status: "reported", summary: "The Sentry page changed its layout." }),
    script: { mode: "active", outcome: "escalate" },
  },
  {
    ...routineRun({ at: "2026-09-24T21:00:00Z", status: "silent", summary: "Nothing new." }),
    script: { mode: "shadow", outcome: "silent", verdict: "agreed" },
  },
  routineRun({ at: "2026-09-21T21:00:00Z", status: "reported", summary: "Opened 1 issue" }),
];

export const RoutineScriptRuns: StoryObj = {
  ...screen(path, {
    prepare: scripted({}, SCRIPT_RUNS),
    play: openScripted(async () => {
      await userEvent.click(await page().findByRole("tab", { name: /^Runs/ }, { timeout: 5000 }));
      await expect(await page().findByText("Done by its script, without AI", {}, { timeout: 5000 })).toBeVisible();
    }),
  }),
  parameters: { layout: "fullscreen", ...scriptCovers },
};
