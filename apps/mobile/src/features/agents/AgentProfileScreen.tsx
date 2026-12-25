import {
  type Agent,
  useAgentDetail,
  useAgentForYou,
  useAiStatus,
  useModelLabel,
  useModels,
  useRoles,
  useUsage,
} from "@agenteschat/client";
import { seesFactsOnly } from "@agenteschat/client/lib/agent-facts";
import { audienceOf, audienceSummary, editsAgent, seesDetails } from "@agenteschat/client/lib/audience";
import { agentThinks } from "@agenteschat/client/lib/brain";
import { modelUnpriced } from "@agenteschat/client/lib/endpoints";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { apiModelName, autoMakerOf } from "@agenteschat/client/lib/providers";
import { isRightHand, tellsNameStory } from "@agenteschat/client/lib/right-hand";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { useAgentSky } from "@/sky/agent-sky";
import {
  type ArtPlace,
  GROUPED_ROW,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  type GroupedRowProps,
  ProviderLogo,
  ROW_ICON,
  RoleMark,
} from "@/ui";
import { openAgentAi } from "../ai/AgentAiScreen";
import { RightHandMine } from "../right-hand/SettingsScreen";
import { Face } from "../shared/Face";
import { useDirectory, useMeId, useNow, useOrgId, useOwnerRoles, useWhen } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { changesAgentAi, ownerNameIn, ownerRoleOf } from "../shared/owner";
import { useWaitingApprovals } from "../shared/queries";
import { SkyPage } from "../shared/SkyPage";
import { openAgentUsage } from "../usage/parts";
import { openAgentEmail, useCopyAddress } from "./AgentEmailScreen";
import { AgentFacts } from "./AgentFacts";
import { AgentGate } from "./AgentGate";
import { didLines, modelRow, profileAiRows, profileFormats } from "./logic";
import { AgentComputer } from "./page/AgentComputer";
import { AgentDoes } from "./page/AgentDoes";
import { AgentHead, AgentHeadSmall } from "./page/AgentHead";
import { AgentNow } from "./page/AgentNow";
import { AgentWaiting } from "./page/AgentWaiting";
import { SKY, TAKES } from "./page/head";
import { Parts } from "./page/Part";
import { useAgentPageMenu } from "./page/useAgentPageMenu";
import { openAgentView } from "./view-link";
import { AccessView } from "./views/AccessView";
import { MemoryView } from "./views/MemoryView";

/**
 * The row of the agent's own email address (ADR 0333), to copy; whoever edits the agent opens its email from it. One
 * that doesn't work says why in its address's place, to them alone: null to the rest.
 */
function useAgentEmailRow(agent: Agent | undefined): GroupedRowProps | null {
  const { t } = useTranslation();
  const copy = useCopyAddress();
  if (!agent?.email) return null;
  const { address, state } = agent.email;
  const works = state === "on";
  const opens = editsAgent(agent);
  if (!works && !opens) return null;
  return {
    icon: "mail",
    label: t("agentPage.tabs.email"),
    sub: works ? address : t(`agentEmail.state.${state}`),
    subLines: 0,
    ...(works ? { buttons: [{ icon: "copy", label: t("agentEmail.copy"), onPress: () => copy(address) }] } : {}),
    ...(opens ? { chevron: true, onPress: () => openAgentEmail(agent.id) } : {}),
  };
}

/**
 * An agent's profile as a teammate, the web's card as the screen (no views): its sky and living body (its presence on
 * the badge), its name with its @ and role; what waits on you and what it is on now; its computer right under that (its
 * last picture and what it does there); who may talk to it and who answers for it; then Details as rows that open
 * their own screens (`openAgentView`): what it thinks with and its month, Access (what it thinks with, what it can use,
 * what it runs without asking), Memory (what it knows about you and how it works, to correct or forget) and what it
 * did for you. Someone it doesn't answer sees only what it is on now. A new agent's checklist is its DM's (ADR 0155 §2),
 * never here: on its page it read as a to-do list about the page's subject, between its head and what it is on.
 */
export function AgentProfileScreen({ id }: { id: string }) {
  return (
    <AgentGate id={id}>
      <Profile id={id} />
    </AgentGate>
  );
}

function Profile({ id }: { id: string }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const when = useWhen();
  const meId = useMeId();
  const now = useNow();
  const agent = dir.agentById.get(id);
  const emailRow = useAgentEmailRow(agent);
  const models = useModels();
  // Someone it doesn't answer (not its owner, not an admin) sees only its public card: no tools, memory or month.
  const details = seesDetails(agent);
  // A teammate's private agent seen through "Editar agentes": its facts, nothing of how it works.
  const facts = seesFactsOnly(agent);
  // The team's right hand (ADR 0137): what it is and how it works, its model, Configurar for who manages agents.
  const rightHand = isRightHand(agent);
  const modelLabel = useModelLabel();
  const detail = useAgentDetail(orgId, id);
  const usage = useUsage(orgId);
  const forYou = useAgentForYou(orgId, id);
  const waiting = new Set(useWaitingApprovals().map((a) => a.id));
  const aiStatus = useAiStatus(orgId);
  const sky = useAgentSky(agentLook(agent).color);
  const actions = useAgentPageMenu(id);
  const head = useCallback((at: ArtPlace, arrived: boolean) => <AgentHead id={id} at={at} arrived={arrived} />, [id]);
  const name = agent?.name ?? detail.data?.name ?? "";
  // A role that answers for it (ADR 0085, addendum of 2026-11-21): its name stands where the person's would.
  const ownerRoles = useOwnerRoles();
  const ownerRole = ownerRoleOf(agent, ownerRoles);
  const owner = ownerNameIn(agent, dir.memberById, ownerRoles);
  // What waits on me has its card above: said once.
  const did = didLines(forYou.data?.items).filter(({ href }) => !(href?.kind === "approval" && waiting.has(href.id)));
  // A computer brain: its maker's mark and the model by the plan that pays for it ("Sonnet pelo plano do Claude"; its
  // computer only where it tells two apart).
  const aiSummary = agent
    ? agentThinks(t, agent, {
        agents: dir.agents,
        models: models.data?.models ?? [],
        ...(aiStatus.data ? { status: aiStatus.data } : {}),
      })
    : null;
  const thinks = agent?.brain && agent.brain.kind !== "model" ? aiSummary : null;
  const formats = profileFormats(when.locale);
  const didHead = t("mobile.intentAgents.did.title", agentGrammar(name));

  const ai = profileAiRows(t, formats, now, {
    brain: agent?.brain,
    fallback: aiSummary?.text ?? null,
    name,
    unpriced: Boolean(agent && modelUnpriced(models.data?.models, agent.model)),
    month: detail.data
      ? {
          budgetUsedPercent: detail.data.budgetUsedPercent,
          monthlyBudgetUsd: detail.data.monthlyBudgetUsd ?? null,
          ...(detail.data.defaultBudgetUsd !== undefined ? { defaultBudgetUsd: detail.data.defaultBudgetUsd } : {}),
          usage: usage.data?.find((u) => u.agentId === id) ?? null,
        }
      : null,
  });
  const maker = aiSummary?.mark;

  return (
    <SkyPage
      look={sky}
      tall={SKY.tall}
      melt={SKY.melt}
      takes={TAKES}
      head={head}
      small={<AgentHeadSmall id={id} />}
      actions={actions}
    >
      {rightHand && agent ? (
        <Parts>
          <AgentNow agentId={id} />
          <AgentComputer agentId={id} watched={details} />
          <AgentWaiting agentId={id} watched={details} />
          <AgentDoes agentId={id} />
          <GroupedHeader>{t("rightHand.settings.mine")}</GroupedHeader>
          <RightHandMine agent={agent} />
          <GroupedHeader
            {...(tellsNameStory(agent)
              ? {
                  hint: {
                    name: t("common.about", { label: t("rightHand.profile.how") }),
                    text: t("rightHand.profile.nameStory"),
                  },
                }
              : {})}
          >
            {t("rightHand.profile.how")}
          </GroupedHeader>
          <GroupedList>
            {emailRow ? <GroupedRow {...emailRow} /> : null}
            <GroupedRow
              icon="shield"
              label={t("rightHand.profile.permissions")}
              hint={{
                name: t("common.about", { label: t("rightHand.profile.permissions") }),
                text: t("rightHand.profile.apps"),
              }}
            />
            <GroupedRow icon="lock" label={t("rightHand.profile.private")} />
            <GroupedRow icon="hash" label={t("rightHand.profile.channels")} />
            <GroupedRow
              {...(agent.brain?.maker
                ? { logo: <ProviderLogo id={agent.brain.maker} size="row" /> }
                : { icon: "brain" as const })}
              label={t("rightHand.profile.model")}
              {...modelRow(
                t,
                agent.brain,
                apiModelName(t, agent.model, modelLabel(agent.model) ?? undefined, autoMakerOf(aiStatus.data, id)),
              )}
            />
          </GroupedList>
          <GroupedFooter>{t("rightHand.profile.shared")}</GroupedFooter>
          {details ? <AccessView id={id} /> : null}
          {/* What it keeps for the viewer and the rules they gave it: theirs to see and take back. */}
          <MemoryView id={id} />
        </Parts>
      ) : details ? (
        // The web's card as the screen: what it is on, its computer, who may talk to it and who answers for it, then
        // Details as rows that open their own screens.
        <Parts>
          <AgentNow agentId={id} />
          <AgentComputer agentId={id} watched />
          <AgentWaiting agentId={id} watched />
          <AgentDoes agentId={id} />
          {agent ? <AudienceGroup agent={agent} /> : null}
          {owner ? (
            <View style={styles.apart}>
              <GroupedList>
                {/* A role that answers for it shows its mark (ADR 0085, addendum of 2026-11-21). */}
                <GroupedRow
                  {...(ownerRole
                    ? { logo: <RoleMark color={ownerRole.color} icon={ownerRole.icon} size={ROW_ICON} /> }
                    : { icon: "person" as const })}
                  label={t("mobile.agent.responsible")}
                  value={owner}
                />
              </GroupedList>
            </View>
          ) : null}
          <GroupedHeader>{t("common.details")}</GroupedHeader>
          <GroupedList>
            {/* What it may use first, as the web's overview shows its apps before anything else. */}
            <GroupedRow
              key="access"
              icon="key"
              label={t("agentPage.tabs.access")}
              chevron
              onPress={() => openAgentView(id, "access")}
            />
            <GroupedRow
              key="thinks"
              {...(maker ? { logo: <ProviderLogo id={maker} size="row" /> } : { icon: "sparkle" as const })}
              {...ai.thinks}
              {...(!rightHand && changesAgentAi(dir.memberById, meId, agent)
                ? { chevron: true, onPress: () => openAgentAi(id) }
                : {})}
            />
            <GroupedRow key="usage" icon="chart" {...ai.usage} chevron onPress={() => openAgentUsage(id)} />
            {emailRow ? <GroupedRow key="email" {...emailRow} /> : null}
            <GroupedRow
              key="memory"
              icon="brain"
              label={t("agentPage.tabs.memory")}
              chevron
              onPress={() => openAgentView(id, "memory")}
            />
            <GroupedRow
              key="did"
              icon="checkc"
              label={didHead}
              {...(did.length > 0 ? { value: String(did.length) } : {})}
              chevron
              onPress={() => openAgentView(id, "did")}
            />
          </GroupedList>
        </Parts>
      ) : facts && agent ? (
        <Parts>
          <AgentFacts
            agent={agent}
            detail={detail.data}
            owner={owner ?? null}
            thinks={thinks?.text ?? modelLabel(agent.model)}
          />
        </Parts>
      ) : (
        <Parts>
          <AgentNow agentId={id} />
          <AgentComputer agentId={id} watched={false} />
          <AgentWaiting agentId={id} watched={false} />
        </Parts>
      )}
    </SkyPage>
  );
}

/**
 * "Who can talk" as the web's card says it: everyone in the workspace or only who answers for it in one row, or its
 * roles and people one row each, with who answers for it (who always may) said under them.
 */
function AudienceGroup({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const org = useOrg().org;
  const dir = useDirectory();
  const roles = useRoles(useOrgId()).data?.roles;
  const ownerRoles = useOwnerRoles();
  const a = audienceOf(agent);
  const ownerRole = ownerRoleOf(agent, ownerRoles);
  const owner = ownerNameIn(agent, dir.memberById, ownerRoles);
  const nameOf = (userId: string) => dir.memberById.get(userId)?.name;
  const roleName = (roleId: string) => roles?.find((r) => r.id === roleId)?.name;
  const picked =
    a.mode === "people"
      ? [
          ...a.roleIds.flatMap((roleId) => {
            const r = roles?.find((x) => x.id === roleId);
            return r
              ? [
                  <GroupedRow
                    key={`role:${roleId}`}
                    leading={<RoleMark color={r.color} icon={r.icon} />}
                    label={r.name}
                  />,
                ]
              : [];
          }),
          ...a.userIds.flatMap((userId) => {
            const m = dir.memberById.get(userId);
            return m
              ? [
                  <GroupedRow
                    key={`person:${userId}`}
                    leading={<Face who={{ type: "person", id: userId }} size={GROUPED_ROW.lead} live={false} />}
                    label={m.name}
                  />,
                ]
              : [];
          }),
        ]
      : [];
  const always =
    a.mode === "people"
      ? ownerRole
        ? t("audience.ownerRoleAlways", { role: ownerRole.name })
        : owner
          ? t("audience.ownerAlways", { name: owner })
          : null
      : null;
  return (
    <>
      <GroupedHeader>{t("audience.section")}</GroupedHeader>
      <GroupedList>
        {picked.length === 0
          ? [
              <GroupedRow
                key="summary"
                icon="members"
                label={audienceSummary(t, agent, nameOf, roleName, org ?? undefined)}
              />,
            ]
          : picked}
      </GroupedList>
      {always ? <GroupedFooter>{always}</GroupedFooter> : null}
    </>
  );
}

const styles = StyleSheet.create({ apart: { marginTop: 24 } });
