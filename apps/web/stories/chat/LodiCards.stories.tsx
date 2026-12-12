import type { AgentProposalCard, TeamProposalCard } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { type FakeState, LODI_ID } from "../../test/fake-api";
import { ENG_ID, GENERAL_ID, NOW, ORG_ID, screen } from "../app";
import { dialogOpen, press } from "../plays";
import { lodiImprovements, lodiProposal, lodiWeek } from "./lodi-cards";

const meta = {
  title: "Web/Chat/Lodi cards",
  parameters: {
    covers: {
      route: "/org/$orgId/dm/agent/$agentId",
      files: [
        "components/TeamPlan.tsx",
        "components/TeamWeekCard.tsx",
        "components/RightHandCards.tsx",
        "components/ActionCard.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const DM = `/org/${ORG_ID}/dm/agent/${LODI_ID}`;

const routine = (name: string) => ({
  name,
  prompt: name,
  schedule: "every day at 9:00 AM",
  rule: null,
  cron: "0 9 * * *",
  timezone: "America/New_York",
  description: "Every day at 9:00 AM",
  report: "when_new" as const,
  access: "read" as const,
});

const TEAM: TeamProposalCard = {
  kind: "team_proposal",
  forUserId: "u-walter",
  params: {
    lead: "2 agents for Acme, each in its own channel.",
    agents: [
      {
        name: "Iris",
        handle: "iris",
        role: "Support",
        line: "Answers customers by chat and email.",
        instructions: "Support",
        appearance: { color: "rose", eyes: "happy", accessory: "flower" },
        channel: "support",
        routines: [routine("Daily summary")],
        firstTask: "Answer the oldest message waiting",
      },
      {
        name: "Max",
        handle: "max",
        role: "Developer",
        line: "Fixes the bugs customers report.",
        instructions: "Developer",
        appearance: null,
        channel: "eng",
        routines: [],
        firstTask: "Look at the newest bug",
      },
    ],
    newChannels: ["support"],
    skills: [{ name: "tone", title: "Tone of voice", description: "how Acme writes", body: "", agents: ["iris"] }],
    weekly: routine("The team's week"),
    approvals: "Iris's replies wait for your approval.",
    invite: ["João"],
  },
  state: "pending",
  decidedByUserId: null,
  decidedAt: null,
  expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString(),
};

/** One new agent, as `propose_agent` posts it for the person who asked: a first task to try it on. */
const AGENT: AgentProposalCard = {
  kind: "agent_proposal",
  forUserId: "u-walter",
  params: {
    draft: {
      name: "Nora",
      handle: "nora",
      role: "Bug triage",
      instructions: "Sorts new bug reports.",
      appearance: { color: "amber", eyes: "happy", accessory: "bow" },
      channelIds: [ENG_ID, GENERAL_ID],
      access: [{ connectionId: "conn-gh", level: "read" }],
      ai: { kind: "model" },
      routine: { ...routine("Morning triage"), prompt: "Read the new issues, flag duplicates and list missing steps." },
    },
    why: "New bug reports wait unread until Walter sorts them on Fridays.",
    firstTask: "Sort this week's new issues",
  },
  state: "pending",
  agentId: null,
  decidedByUserId: null,
  decidedAt: null,
  expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString(),
};

const proposal = (s: FakeState) => lodiProposal(s, structuredClone(TEAM));
const agent = (s: FakeState) => lodiProposal(s, structuredClone(AGENT));

/** Lodi proposes one agent: its why, the agent and its role, Create and test. What it gets stays folded. */
export const AgentProposal: StoryObj = screen(DM, { state: agent });

/** The same, unfolded: the AI it would think with, its channels, apps and routine, a line each. */
export const AgentProposalOpen: StoryObj = screen(DM, {
  state: agent,
  play: async () => {
    await press("What Nora gets");
  },
});

/** Lodi's team card: the agents, their channels and routines, Create the team. */
export const TeamProposal: StoryObj = screen(DM, { state: proposal });

/** Adjust one agent of the proposed team before it is made. */
export const AdjustAgent: StoryObj = screen(DM, {
  state: proposal,
  play: async () => {
    await press("Adjust Iris");
    await dialogOpen("Adjust Iris");
  },
});

/** The proposed team as a map: a column per channel, the people on top. */
export const TeamMap: StoryObj = screen(DM, {
  state: proposal,
  play: async () => {
    await press("See as a map");
    await dialogOpen("The team as a map");
  },
});

/** Lodi's weekly card: four numbers, what worked, its suggestions. */
export const TeamWeek: StoryObj = screen(DM, { state: lodiWeek });

/** A day with two improvements and nothing waiting for the reader. */
export const DailyImprovements: StoryObj = screen(DM, { state: lodiImprovements("day") });

/** A long skill name on the same card as this week's suggestions. */
export const WeeklyImprovements: StoryObj = {
  ...screen(DM, { state: lodiImprovements("week") }),
  tags: ["narrow", "long-text"],
};

/** Asking Lodi in the DM brings the same live changes, without a schedule or suggestions. */
export const ImprovementsOnRequest: StoryObj = screen(DM, { state: lodiImprovements("asked") });

/** An old recap after the reader lost access to all of its changes. */
export const ImprovementsUnavailable: StoryObj = screen(DM, {
  state: (s) => {
    lodiImprovements("day")(s);
    s.proposals = [];
    return s;
  },
});

/** Putting back one improvement leaves the other in effect. */
export const ImprovementUndone: StoryObj = screen(DM, {
  state: lodiImprovements("day"),
  play: async () => {
    await press(/Undo · Ada/);
  },
});

/** When the weekly card comes, changed from its foot. */
export const TeamWeekSchedule: StoryObj = screen(DM, {
  state: lodiWeek,
  play: async () => {
    await press("Change");
    await dialogOpen("When it comes");
  },
});
