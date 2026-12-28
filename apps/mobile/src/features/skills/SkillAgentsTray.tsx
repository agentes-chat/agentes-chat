import type { Skill } from "@agenteschat/client";
import { useSkillAction, useSkills } from "@agenteschat/client";
import { can } from "@agenteschat/client/lib/permissions";
import { skillViewer } from "@agenteschat/client/lib/skill-changes";
import { skillTitle } from "@agenteschat/client/lib/skills";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { GroupedList, GroupedRow } from "@/ui";
import { useFailed } from "../routines/hooks";
import { AgentsTray } from "../shared/AgentsTray";
import { useDirectory, useMeId } from "../shared/hooks";
import { useKnowers } from "./useKnowers";

/**
 * Which agents know a skill, each touch saved: on, they use it whenever the work asks for it. For who manages a team
 * one, whether the agents made from now on do too.
 */
export function SkillAgentsTray({ skill }: { skill: Skill }) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const me = useMeId() ?? "";
  const dir = useDirectory();
  const action = useSkillAction(orgId);
  const failed = useFailed();
  // The tray is drawn once with what it was opened with: who knows it now is read from the library.
  const now = useSkills(orgId).data?.find((s) => s.id === skill.id) ?? skill;
  const known = useKnowers(now).map((a) => a.id);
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
  const manages = !now.ownerUserId && skillViewer(now, me, can(org, "manage_agents")).manages;
  const [born, setBorn] = useState<boolean | null>(null);
  const newOnes = born ?? now.defaultForNewAgents;
  const forNew = () => {
    setBorn(!newOnes);
    action.mutate(
      { type: "update", id: skill.id, patch: { defaultForNewAgents: !newOnes } },
      {
        onError: (error) => {
          failed(error);
          setBorn(newOnes);
        },
      },
    );
  };
  return (
    <AgentsTray
      title={t("skills.one.agents")}
      subtitle={t("skills.one.agentsText", { name: skillTitle(now) })}
      agents={dir.agents}
      picked={dir.agents.filter((a) => touched.get(a.id) ?? known.includes(a.id)).map((a) => a.id)}
      onPick={pick}
      after={
        manages ? (
          <GroupedList>
            <GroupedRow
              icon="personAdd"
              label={t("skills.one.newAgents")}
              sub={t("skills.one.newAgentsText")}
              toggle={newOnes}
              onPress={forNew}
            />
          </GroupedList>
        ) : undefined
      }
    />
  );
}
