import { seesFactsOnly } from "@agenteschat/client/lib/agent-facts";
import { managesAgent, seesDetails } from "@agenteschat/client/lib/audience";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import { useOrg } from "@/providers/org";
import { useDirectory, useOwnerRoles, useOwnsAgent } from "../shared/hooks";
import { ownerNameIn, ownerRoleOf } from "../shared/owner";

/** An agent as each part of its page reads it: what I see and decide of it, and who answers for it. */
export function useAgentRights(id: string) {
  const dir = useDirectory();
  const org = useOrg().org;
  const ownerRoles = useOwnerRoles();
  const owns = useOwnsAgent();
  const agent = dir.agentById.get(id);
  const mine = owns(agent);
  return {
    agent,
    dir,
    org,
    /** Someone it doesn't answer (not its owner, not an admin) sees only its card: no tools, memory or month. */
    details: seesDetails(agent),
    /** A teammate's private agent seen through "Editar agentes": its facts, nothing of how it works. */
    facts: seesFactsOnly(agent),
    /** The team's right hand (ADR 0137). */
    rightHand: isRightHand(agent),
    /** A personal workspace's agent (ADR 0159 §3): its rules, repositories and the rest are in Advanced. */
    personal: isPersonal(org),
    mine,
    /** Its owner or who manages it (the server's `canManage`: "Editar qualquer agente" where it reaches). */
    decides: mine || managesAgent(agent),
    /** Who answers for it: the person's name or the role's. */
    owner: ownerNameIn(agent, dir.memberById, ownerRoles),
    ownerRole: ownerRoleOf(agent, ownerRoles),
  };
}
