import { type Agent, useSkillsInRun } from "@agenteschat/client";
import { skillAgents, skillAsk, skillLine, skillTitle } from "@agenteschat/client/lib/skills";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, useWindowDimensions } from "react-native";
import { useMeId, useOrgId } from "../shared/hooks";
import { PICKER_ROOM, PickerHeading, PickerRow } from "./ChannelPicker";
import { ComposerPopover } from "./ComposerPopover";

/**
 * The "/" picker (the "#" picker's card): the skills on for the agents asked, the team's and one's own, whose name has
 * the query, under each agent's name when several are asked. Tapping one starts the message with a request to use it.
 * Nothing when none matches.
 */
export function SkillPicker({
  text,
  agents,
  dmAgent,
  pick,
}: {
  /** The message so far: "/word" or "@handle /word" (`skillAsk`). */
  text: string;
  /** The agents here that answer me. */
  agents: readonly Agent[];
  /** The agent whose own conversation this is: the request doesn't name it. */
  dmAgent?: Agent;
  pick: (words: string) => void;
}) {
  const { t } = useTranslation();
  const maxHeight = useWindowDimensions().height * PICKER_ROOM;
  const ask = skillAsk(text);
  const asked = skillAgents(ask?.handle, agents, dmAgent);
  const found = useSkillsInRun(useOrgId(), asked, useMeId() ?? "").filter(({ skill }) =>
    skill.name.toLowerCase().includes(ask?.query.toLowerCase() ?? ""),
  );
  if (found.length === 0) return null;
  return (
    <ComposerPopover label={t("skills.title")}>
      <ScrollView keyboardShouldPersistTaps="always" style={{ flexGrow: 0, maxHeight }}>
        {found.map(({ agent, skill: s }, i) => {
          const first = agent !== found[i - 1]?.agent;
          return (
            <Fragment key={`${agent.id}:${s.id}`}>
              {first && asked.length > 1 ? <PickerHeading>{agent.name}</PickerHeading> : null}
              <PickerRow
                first={first}
                icon="bolt"
                name={`/${s.name}`}
                line={skillLine(s)}
                said={[`/${s.name}`, skillLine(s)].filter(Boolean).join(", ")}
                onPress={() =>
                  pick(
                    `${agent === dmAgent ? "" : `@${agent.handle} `}${t("composer.skillInsert", { name: skillTitle(s) })}`,
                  )
                }
              />
            </Fragment>
          );
        })}
      </ScrollView>
    </ComposerPopover>
  );
}
