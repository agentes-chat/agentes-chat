import type { Skill } from "@agenteschat/client";
import { useSkillAction, useSkills, useSkillUsage } from "@agenteschat/client";
import { skillTitle } from "@agenteschat/client/lib/skills";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentsTray } from "../shared/AgentsTray";
import { useDirectory, useErrorToast, useOrgId } from "../shared/hooks";

/** Which agents know a skill, each touch saved: on, they use it whenever the work asks for it. */
export function SkillAgentsTray({ skill }: { skill: Pick<Skill, "id" | "name" | "title" | "agentIds"> }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const action = useSkillAction(orgId);
  const failed = useErrorToast();
  // The tray is drawn once with what it was opened with: who knows it now is read from the library.
  const now = useSkills(orgId).data?.find((s) => s.id === skill.id) ?? skill;
  // An older server says who knows a skill agent by agent.
  const told = useSkillUsage(orgId, now.agentIds === undefined).get(skill.id);
  const known = now.agentIds ?? told?.map((a) => a.id) ?? [];
  // What was touched here stands from that moment, before the library is read again.
  const [touched, setTouched] = useState<ReadonlyMap<string, boolean>>(new Map());
  const pick = (agentId: string, enabled: boolean) => {
    setTouched((all) => new Map(all).set(agentId, enabled));
    action.mutate(
      { type: "assign", agentId, skills: [{ skillId: skill.id, enabled }] },
      {
        onError: (error) => {
          failed(error);
          setTouched((all) => new Map(all).set(agentId, !enabled));
        },
      },
    );
  };
  return (
    <AgentsTray
      title={t("skills.agents.dialogTitle", { name: skillTitle(now) })}
      subtitle={t("skills.agents.dialogText")}
      agents={dir.agents}
      picked={dir.agents.filter((a) => touched.get(a.id) ?? known.includes(a.id)).map((a) => a.id)}
      onPick={pick}
    />
  );
}
