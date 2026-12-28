import type {
  AgentProposalCard,
  Message,
  TeamAgentDraft,
  TeamProposalCard,
  WorkspaceActionCard,
} from "@agenteschat/client";
import { ADA_ID, ATLAS_ID, ENG_ID, type FakeState, NOW } from "../../web/test/fake-api";
import { DESIGN_ID } from "./worlds";

/** Ada in a section of one's own beside #design, and Atlas off the person's list ("Agentes escondidos" in Personalizar). */
export function ownList(state: FakeState) {
  state.sidebarView = {
    agentSort: "workspace",
    pins: null,
    sections: [{ id: "s-launch", name: "Launch", channelIds: [DESIGN_ID, `agent:${ADA_ID}`] }],
    hiddenAgents: [ATLAS_ID],
  };
}

/** Not decided yet. */
const open = { state: "pending" as const, forUserId: "u-walter", decidedByUserId: null, decidedAt: null };
const expiresAt = new Date(NOW.getTime() + 7 * 86_400_000).toISOString();

/** A card of Ada's in #design. */
const propose = (
  state: FakeState,
  id: string,
  minutes: number,
  actionCard: NonNullable<Message["meta"]>["actionCard"],
) =>
  state.messages.push({
    id,
    channelId: DESIGN_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "",
    mentionedAgentIds: [],
    agentRunId: null,
    meta: { actionCard },
    createdAt: new Date(NOW.getTime() - minutes * 60_000).toISOString(),
  });

/**
 * In #design, an agent and a team to make, each card with who will talk to them: also the review of the first
 * (`/new-agent?proposal=m-proposal`).
 */
export function proposals(state: FakeState) {
  propose(state, "m-proposal", 9, {
    ...open,
    expiresAt,
    kind: "agent_proposal",
    agentId: null,
    params: {
      why: "The weekly report takes an hour of copying numbers. One agent can keep it ready.",
      draft: {
        name: "Grace",
        handle: "grace",
        role: "Reports",
        hello: "I keep the weekly report ready.",
        instructions: "Collect the week's numbers and write the report.",
        appearance: { color: "teal", eyes: "round", accessory: "glasses" },
        channelIds: [ENG_ID],
        access: [],
        ai: { kind: "model" },
      },
    },
  } satisfies AgentProposalCard);
  const mate = (name: string, role: string, line: string, color: "violet" | "sky"): TeamAgentDraft => ({
    name,
    handle: name.toLowerCase(),
    role,
    line,
    instructions: "",
    appearance: { color, eyes: "round", accessory: "glasses" },
    channel: "design",
    routines: [],
    firstTask: "",
  });
  propose(state, "m-team", 7, {
    ...open,
    expiresAt,
    kind: "team_proposal",
    params: {
      lead: "Two agents for the launch, both in #design.",
      agents: [
        mate("Iris", "Copy", "Writes and checks every text of the launch.", "violet"),
        mate("Otis", "Assets", "Keeps the pictures and their sizes in order.", "sky"),
      ],
      newChannels: [],
      skills: [],
      weekly: null,
      approvals: "",
      invite: [],
    },
  } satisfies TeamProposalCard);
}

/** Three agents out of the team, to bring back together from Agentes' "Arquivados". */
export function archived(state: FakeState) {
  state.former = (["Maya", "Oscar", "Pia"] as const).map((name) => ({
    id: `a-${name.toLowerCase()}`,
    name,
    role: "Support",
    appearance: null,
    deleted: false,
    canManage: true,
  }));
}

/** Two departments, and in #design a card that proposes a third with a mark of its own. */
export function departments(state: FakeState) {
  state.agentGroups = [
    { id: "g-eng", name: "Engineering", agentIds: [ADA_ID], color: "sky", icon: "code" },
    { id: "g-support", name: "Support", agentIds: [ATLAS_ID], color: "teal", icon: "message" },
  ];
  propose(state, "m-department", 5, {
    ...open,
    kind: "workspace_action",
    params: {
      action: "department",
      input: { op: "create", name: "Launch" },
      words: { name: "Launch", variant: "create", lead: "João", color: "rose", icon: "star" },
      needs: "manage_agents",
      why: "The two new agents work on the launch and have no department yet.",
    },
  } satisfies WorkspaceActionCard);
}
