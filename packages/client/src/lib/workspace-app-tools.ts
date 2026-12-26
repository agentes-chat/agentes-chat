import type { TFunction } from "i18next";
import type { Agent, ApprovalsLevel, WorkspaceAppTool, WorkspaceAppTools } from "../api/types";
import { actsAloneLine, sensitiveAsks } from "./approvals-level";
import { managesAgent } from "./audience";
import { workerChoices } from "./workspace-app-agents";

/** What a Workspace app goes by where an agent's connectors are listed and on its approvals (the engine's word). */
export const WORKSPACE_APP = "workspace_app";

/** Whether a call's service (`workspace_app:orders`) is one of the workspace's own apps. */
export const isAppService = (service: string | null | undefined) => service?.startsWith(`${WORKSPACE_APP}:`) ?? false;

/** What a tool may do, as its row says it (ADR 0409 §2). */
export const appToolKindWords = (t: TFunction, kind: WorkspaceAppTool["kind"]) => t(`workspaceApps.tools.kind.${kind}`);

/** The choices of a tool's row, in order: letting the app decide only where its own code does. */
export const appToolChoices = (tool: Pick<WorkspaceAppTool, "decides">): WorkspaceAppTool["choice"][] =>
  tool.decides ? ["ask", "app", "never"] : ["ask", "never"];

/**
 * Said beside the choices of an app's tools where the workspace's agents never ask (ADR 0173, ADR 0409 §2): "Ask every
 * time" asks nobody there, and nor does the app's own code. Null: they do ask, or no choice says so.
 */
export const asksNobodyLine = (
  t: TFunction,
  choices: readonly WorkspaceAppTool["choice"][],
  level: ApprovalsLevel | null | undefined,
) => (sensitiveAsks(level) || choices.every((choice) => choice === "never") ? null : actsAloneLine(t));

/**
 * Said on the Tools tab while no agent reads the app's App skills, since one is told of them with the app's tools (ADR
 * 0409 §3): what is missing, and in `agents` the ones I may give the app to, each on its own page. Null: nothing to say.
 */
export function skillsUnreadNote<A extends Pick<Agent, "name" | "builtin" | "former" | "canManage">>(
  t: TFunction,
  { skillsUnread, manages }: Pick<WorkspaceAppTools, "skillsUnread" | "manages">,
  agents: readonly A[],
): { line: string; agents: A[] } | null {
  if (!skillsUnread) return null;
  const next = {
    no_tools: () => t("workspaceApps.tools.skills.noTools"),
    // Its owner reads beside this whom to ask.
    not_offered: () => manages && t("workspaceApps.tools.skills.offer"),
    not_given: () => t("workspaceApps.tools.skills.give"),
  }[skillsUnread]();
  return {
    line: [t("workspaceApps.tools.skills.unread"), next].filter(Boolean).join(" "),
    agents: skillsUnread === "not_given" ? workerChoices(agents.filter(managesAgent)) : [],
  };
}
