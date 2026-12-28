import { afterEach, expect, test } from "bun:test";
import type { AgentProposalCard, ApiClient, Message, PackageCard, TeamProposalCard } from "@agenteschat/client";
import { PRIVATE_AUDIENCE } from "@agenteschat/client/lib/audience";
import type { AgentImport } from "../../src/features/agents/useAgentImport";
import {
  ATLAS_ID,
  asked,
  controls,
  ENG_ID,
  meWithRole,
  ORG_ID,
  phone,
  press,
  seedState,
  show,
  tell,
  until,
  words,
} from "../render";

const { chooseOption, optionPickNow } = await import("../../src/features/dashboards/option-pick");
const { endNewAgent, newAgentNow, startNewAgent } = await import("../../src/features/agents/new-agent-flow");
const { NewAgentCardScreen, NewAgentScreen } = await import("../../src/features/agents/NewAgentScreen");
const { AgentProposalView } = await import("../../src/features/agents/ProposalCard");
const { ImportPreview } = await import("../../src/features/agents/ImportAgents");
const { TeamCard } = await import("../../src/features/right-hand/TeamCard");
const { TeamTemplateScreen } = await import("../../src/features/right-hand/TeamTemplates");
const { AgentPackageCard } = await import("../../src/features/ai/AgentPackageCard");
const { SheetHostProvider } = await import("../../src/features/shared/SheetHost");

const JOAO = "u-joao";
const EVERYONE = { ...PRIVATE_AUDIENCE, mode: "everyone" as const };
const TALKS = /^Who can talk, /;
const talks = () => controls().find((c) => TALKS.test(c));
const pickEveryone = async () => {
  await press(TALKS);
  await press("Everyone in the workspace");
};
/** Checks João on the screen that lists the roles and the people. */
const pickJoao = async () => {
  await press(TALKS);
  await press("Only some people or roles");
  expect(phone.opened).toEqual(["/option-pick"]);
  await tell(() => chooseOption(`person:${JOAO}`));
};

afterEach(() => {
  const open = newAgentNow();
  if (open) endNewAgent(open.id);
});

const made = async (change: () => Promise<void>) => {
  startNewAgent({
    what: "Answers customers",
    suggested: "Lia",
    from: null,
    channelId: null,
    accountId: null,
    levels: {},
    mail: {},
    audience: PRIVATE_AUDIENCE,
  });
  const { state } = await show(<NewAgentCardScreen />);
  expect(talks()).toBe("Who can talk, Only you, for now");
  await change();
  await press("Create Lia");
  // Their conversation opens last, which must not land in the next one's screen.
  await until(() => expect(phone.opened.at(-1)).toStartWith("/chat/"));
  return asked(state, "agents.create").at(-1)?.[1];
};

test("a new agent starts mine alone, or answers who I pick on their card, and the server is told I chose", async () => {
  expect(await made(async () => {})).toMatchObject({ audience: PRIVATE_AUDIENCE, audienceChosen: true });
  expect(await made(pickEveryone)).toMatchObject({ audience: EVERYONE, audienceChosen: true });
  const some = await made(async () => {
    await pickJoao();
    expect(talks()).toContain("João");
  });
  expect(some).toMatchObject({ audience: { ...PRIVATE_AUDIENCE, mode: "people", userIds: [JOAO] } });
  // With nobody left checked it is mine alone again.
  const none = await made(async () => {
    await pickJoao();
    await tell(() => chooseOption(`person:${JOAO}`));
  });
  expect(none).toMatchObject({ audience: PRIVATE_AUDIENCE });
});

const proposal = (over: Partial<AgentProposalCard> = {}): AgentProposalCard => ({
  kind: "agent_proposal",
  forUserId: "u-walter",
  params: {
    draft: {
      name: "Grace",
      handle: "grace",
      role: "Support",
      instructions: "",
      appearance: null,
      channelIds: [],
      access: [],
      ai: { kind: "model" } as never,
    },
    why: "",
  },
  state: "pending",
  agentId: null,
  decidedByUserId: null,
  decidedAt: null,
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  ...over,
});
const proposed = (card: AgentProposalCard, id: string) => (
  <AgentProposalView messageId={id} proposerId={ATLAS_ID} card={card} />
);

test("a proposal's card says who will talk to the agent and takes another pick; untouched, the card's own holds", async () => {
  const first = await show(proposed(proposal(), "m-1"));
  expect(talks()).toBe("Who can talk, Only you, for now");
  await press("Create Grace");
  expect(asked(first.state, "agents.createProposed").at(-1)?.[2]).not.toHaveProperty("audience.mode");

  const second = await show(proposed(proposal(), "m-2"));
  await pickEveryone();
  await press("Create Grace");
  expect(asked(second.state, "agents.createProposed").at(-1)?.[2]).toMatchObject({ audience: EVERYONE });
});

test("a proposal made for somebody else answers them too, by name", async () => {
  await show(proposed(proposal({ forUserId: JOAO }), "m-3"));
  expect(talks()).toContain("João");
});

const message = (meta: object): Message => ({
  id: "m-card",
  channelId: ENG_ID,
  threadId: null,
  author: { type: "agent", id: ATLAS_ID },
  body: "",
  agentRunId: null,
  mentionedAgentIds: [],
  meta: meta as NonNullable<Message["meta"]>,
  createdAt: new Date().toISOString(),
});
const plan: TeamProposalCard["params"] = {
  lead: "A team for the store",
  agents: [
    {
      name: "Iara",
      handle: "iara",
      role: "Support",
      line: "Answers customers.",
      instructions: "",
      appearance: null,
      channel: "eng",
      routines: [],
      firstTask: "",
    },
  ],
  newChannels: [],
  skills: [],
  weekly: null,
  approvals: "",
  invite: [],
};

test("a pick made on a proposal's card is still there in its review", async () => {
  const card = proposal();
  await show(proposed(card, "m-5"));
  await pickEveryone();
  await show(<NewAgentScreen proposalId="m-5" />, {
    server: (api) => {
      api.agents.proposal = async () => ({ ...card, messageId: "m-5", canDecide: true }) as never;
    },
  });
  expect(talks()).toBe("Who can talk, Everyone in the workspace");
});

test("a proposal that names who answers for the agent says them, never that it is only me", async () => {
  const card = proposal();
  card.params.draft.settings = [{ field: "owner", to: JOAO }];
  await show(proposed(card, "m-6"));
  expect(talks()).toBe("Who can talk, Only João");
  await press(TALKS);
  await press("Only some people or roles");
  const { options } = optionPickNow() ?? { options: [] };
  // João answers for them already, and I am one to pick.
  expect(options.map((o) => o.key)).toContain("person:u-walter");
  expect(options.map((o) => o.key)).not.toContain(`person:${JOAO}`);
});

test("a team's card and a template's page take one pick for all of their agents", async () => {
  const card: TeamProposalCard = {
    kind: "team_proposal",
    forUserId: "u-walter",
    params: plan,
    state: "pending",
    decidedByUserId: null,
    decidedAt: null,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  };
  const team = await show(<TeamCard message={message({ actionCard: card })} />);
  await pickEveryone();
  await press("Create the team");
  expect(asked(team.state, "agents.createTeam").at(-1)?.[2]).toEqual(EVERYONE);

  const state = seedState();
  state.teamTemplates = [{ id: "store", name: "Store", sub: "", description: "For a store", team: plan }];
  await show(<TeamTemplateScreen id="store" />, { state });
  await press("Create the team");
  expect(asked(state, "agents.applyTeamTemplate").at(-1)?.[3]).toEqual(PRIVATE_AUDIENCE);
  await show(<TeamTemplateScreen id="store" />, { state });
  await pickEveryone();
  await press("Create the team");
  expect(asked(state, "agents.applyTeamTemplate").at(-1)?.[3]).toEqual(EVERYONE);
});

test("a package's card installs its agents for who was picked there", async () => {
  const card: PackageCard = {
    kind: "agent_package",
    forUserId: "u-walter",
    state: "pending",
    sourceMessageId: "m1",
    fileId: "f1",
    version: 1,
    digest: "c".repeat(64),
    name: "Studio",
    description: "",
    agents: [{ name: "Luma", handle: "luma", role: "Video", appearance: {}, skills: [] }],
    totals: { skills: 0, pages: 0, columns: 0, tasks: 0, routines: 0, scripts: 0 },
    schedules: [],
  };
  const decided: unknown[] = [];
  await show(
    <SheetHostProvider>
      <AgentPackageCard message={message({ actionCard: card })} card={card} />
    </SheetHostProvider>,
    {
      server: (api) => {
        const decide = async (...[, , , , choices]: Parameters<NonNullable<ApiClient["agentPackages"]>["decide"]>) => {
          decided.push(choices);
          return { channelId: ENG_ID, card: { ...card, state: "installed" as const } };
        };
        Object.assign(api, { agentPackages: { ...api.agentPackages, decide } });
      },
    },
  );
  expect(talks()).toBe("Who can talk, Only you, for now");
  await pickEveryone();
  await press("Install package");
  expect(decided).toEqual([{ audience: EVERYONE }]);
});

test("an import says its new agents start mine alone, not where none is new", async () => {
  const preview = (action: "create" | "update") => (
    <ImportPreview
      orgId={ORG_ID}
      imp={
        {
          planned: {
            bundle: { source: { kind: "agenteschat", name: "Export" }, agents: [], todo: [] },
            items: [{ kind: "agent", key: "lia", label: "Lia", action }],
          },
          picks: [],
          blocked: new Map(),
          progress: null,
        } as unknown as AgentImport
      }
    />
  );
  const said = "New agents answer only you until you share each one on their page.";
  await show(preview("create"));
  expect(words()).toContain(said);
  await show(preview("update"));
  expect(words()).not.toContain(said);
});

test("an import says which department each new agent goes to", async () => {
  const state = seedState();
  state.agentGroups = [{ id: "g1", name: "Sales", agentIds: [], color: "teal", icon: "star" }];
  await show(
    <ImportPreview
      orgId={ORG_ID}
      imp={
        {
          planned: {
            bundle: { source: { kind: "agenteschat", name: "Export" }, agents: [], todo: [] },
            items: [
              { kind: "agent", key: "lia", label: "Lia", action: "create", department: "Sales" },
              { kind: "agent", key: "max", label: "Max", action: "update" },
            ],
          },
          picks: [],
          blocked: new Map(),
          progress: null,
        } as unknown as AgentImport
      }
    />,
    { state },
  );
  expect(controls().slice(0, 2)).toEqual(["Department: Sales, Lia, @lia", "Max, @max, will update"]);
});

test("a new agent goes to the department picked on their card, asked only of who may put it there and once there is one", async () => {
  const card = async (state = seedState()) => {
    startNewAgent({
      what: "Answers customers",
      suggested: "Lia",
      from: null,
      channelId: null,
      accountId: null,
      levels: {},
      mail: {},
      audience: PRIVATE_AUDIENCE,
    });
    await show(<NewAgentCardScreen />, { state });
    return state;
  };
  const asks = () => controls().find((c) => c.startsWith("Department, "));
  await card();
  expect(asks()).toBeUndefined();
  const withSales = () => {
    const state = seedState();
    state.agentGroups = [{ id: "g1", name: "Sales", agentIds: [] }];
    return state;
  };
  const state = await card(withSales());
  expect(asks()).toBe("Department, No department");
  await press(/^Department, /);
  await press("Sales");
  expect(asks()).toBe("Department, Sales");
  await press("Create Lia");
  expect(state.agentGroups?.[0]?.agentIds).toEqual([state.agents.at(-1)?.id ?? ""]);
  const member = withSales();
  meWithRole(member, ["post", "create_agents"]);
  await card(member);
  expect(talks()).toBeDefined();
  expect(asks()).toBeUndefined();
});

test("someone alone in a personal workspace isn't asked", async () => {
  const state = seedState();
  state.members = state.members.filter((m) => m.userId === "u-walter");
  const org = state.me?.organizations[0];
  if (org) Object.assign(org, { mode: "personal" });
  await show(proposed(proposal(), "m-4"), { state });
  expect(talks()).toBeUndefined();
  expect(controls()).toContain("Create Grace");
});
