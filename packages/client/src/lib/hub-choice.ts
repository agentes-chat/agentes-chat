import type { HubDecision, HubRule } from "../api/agent-hub";

export type RuleChoice = HubDecision | "none" | `approve:${string}`;
type Decision = Pick<HubRule, "decision" | "approverRoleId">;
export function ruleChoice(rule?: Decision): RuleChoice {
  return rule?.decision === "approve" && rule.approverRoleId
    ? `approve:${rule.approverRoleId}`
    : (rule?.decision ?? "none");
}
export function ruleFields(choice: Exclude<RuleChoice, "none">): Decision {
  if (choice === "approve" || choice === "allow" || choice === "deny") return { decision: choice };
  return { decision: "approve", approverRoleId: choice.slice("approve:".length) };
}
export function reviewChoices(roles: readonly { id: string }[]): RuleChoice[] {
  return roles.map<RuleChoice>(({ id }) => `approve:${id}`);
}
export function reviewer(choice: string, roles: readonly { id: string; name: string }[]) {
  if (!choice.startsWith("approve:")) return undefined;
  const id = choice.slice("approve:".length);
  return roles.find((r) => r.id === id)?.name ?? id;
}
