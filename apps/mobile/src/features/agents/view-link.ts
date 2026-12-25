import { router } from "@/ui/navigation";

/** The parts of an agent that open on a screen of their own: what it can reach, what it knows, what it did for you. */
export type AgentView = "access" | "memory" | "did";

/** One part of an agent on its own pushed screen (`agent-view/[id]?v=`), back to its page. */
export const openAgentView = (id: string, view: AgentView) =>
  router.push({ pathname: "/agent-view/[id]", params: { id, v: view } });
