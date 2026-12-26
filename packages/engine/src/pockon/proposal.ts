import { type Database, inArray, schema } from "@agenteschat/db";
import { createProposedAgent, denyAgentProposal, getAgentProposal } from "../agent-proposals";
import type { AppPrincipal } from "../apps/grants";
import { ForbiddenError, NotFoundError } from "../errors";
import { publishMachineAgentsChanged } from "../machines";
import { pockonLooks } from "./look";
import { bytesOf, POCKON_MAX_BYTES, type PockonDeps } from "./service";

type Proposal = Awaited<ReturnType<typeof getAgentProposal>>;

/** Everything one click gives the new agent, a line each, by name: what the card in the app lists. */
async function given(db: Database, { draft }: Proposal["params"]) {
  const { channels, connectorConnections: connections } = schema;
  const [rooms, apps] = await Promise.all([
    draft.channelIds.length
      ? db.select({ id: channels.id, name: channels.name }).from(channels).where(inArray(channels.id, draft.channelIds))
      : [],
    draft.access.length
      ? db
          .select({ id: connections.id, label: connections.label })
          .from(connections)
          .where(
            inArray(
              connections.id,
              draft.access.map((a) => a.connectionId),
            ),
          )
      : [],
  ]);
  return [
    ...rooms.map((c) => ({ kind: "channel", name: `#${c.name}` })),
    ...draft.access.map((a) => ({
      kind: "app",
      name: apps.find((c) => c.id === a.connectionId)?.label ?? "?",
      level: a.level,
    })),
    ...(draft.mail ?? []).map((m) => ({ kind: "mail", name: m.address, level: m.level })),
    ...(draft.routine
      ? [{ kind: "routine", name: draft.routine.name, when: draft.routine.schedule, prompt: draft.routine.prompt }]
      : []),
    ...(draft.settings ?? []).map((s) => ({ kind: "setting", name: s.field, value: JSON.stringify(s.to) })),
    ...(draft.approvals ? [{ kind: "setting", name: "approvals", value: draft.approvals }] : []),
  ];
}

/**
 * A proposed agent as the gadget shows it: its look, what it is told and all it would get. As with an approval, it is
 * created from the gadget only when all of that fit, otherwise the gadget says that it waits in the app.
 */
export async function pockonProposal(db: Database, orgId: string, view: Proposal, scopes: readonly string[]) {
  const { draft, why } = view.params;
  const data = {
    type: "proposal" as const,
    id: view.messageId,
    agent: view.proposedByAgentId,
    name: draft.name,
    handle: draft.handle,
    role: draft.role,
    look: (await pockonLooks(db, orgId))(draft.appearance),
    why: why.slice(0, 400),
    instructions: draft.instructions,
    gets: await given(db, view.params),
    decide: view.canDecide && scopes.includes("manage"),
    expires_at: view.expiresAt,
  };
  return bytesOf(data) <= POCKON_MAX_BYTES ? data : { ...data, instructions: "", gets: [], decide: false };
}

/** The person's yes or no to a proposed agent on the gadget, under their own permissions. */
export async function decideProposalFromPockon(deps: PockonDeps, p: AppPrincipal, messageId: string, yes: boolean) {
  const view = await getAgentProposal(deps, p.userId, p.orgId, messageId);
  // Refusing is always safe; creating takes what the gadget was allowed to show whole.
  const allowed = yes ? (await pockonProposal(deps.db, p.orgId, view, p.scopes)).decide : p.scopes.includes("manage");
  if (!allowed && view.canDecide) throw new ForbiddenError("Decide this one in the app", "pockon.open_app");
  if (!yes) {
    await denyAgentProposal(deps, p.userId, p.orgId, messageId);
    return { ok: true as const };
  }
  // Not open any more: the claim says why (decided, expired, or not theirs to decide).
  const made = await createProposedAgent(deps, p.userId, p.orgId, messageId);
  if (!made.agent) throw new NotFoundError("Agent not found");
  if (made.agent.machineId) await publishMachineAgentsChanged(deps.pubsub, p.orgId);
  return { ok: true as const, agent: made.agent.id };
}
