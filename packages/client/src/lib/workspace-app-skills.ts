import type { TFunction } from "i18next";
import type { Agent, WorkspaceAppTools } from "../api/types";
import { managesAgent } from "./audience";
import { workerChoices } from "./workspace-app-agents";

/**
 * Said on the Tools tab while no agent reads the app's App skills, since one is told of them with the app's tools (ADR
 * 0409 §4): what is missing, and in `agents` the ones I may give the app to, each on its own page. Null: nothing to say.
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
