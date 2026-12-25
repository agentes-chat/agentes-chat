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
import { approvalTitle } from "@agenteschat/client/lib/approval-words";
import { audienceOf, audienceSummary, editsAgent, managesAgent, seesDetails } from "@agenteschat/client/lib/audience";
import { agentThinks } from "@agenteschat/client/lib/brain";
import { modelUnpriced } from "@agenteschat/client/lib/endpoints";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { aiStateOf } from "@agenteschat/client/lib/no-ai";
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
  SCREEN_X,
} from "@/ui";
import { router } from "@/ui/navigation";
import { openAgentAi } from "../ai/AgentAiScreen";
import { openConnectAi } from "../ai/NoAiCard";
import { usePlanHold } from "../ai/parts";
import { SignedOutRows } from "../ai/SignedOutRows";
import { useInCallText } from "../calls/entry";
import { AgentComputerCard } from "../computer/AgentComputerRow";
import { KeptRunningList } from "../computer/KeptRunning";
import { chatHref } from "../links/logic";
import { UsageQueueSheet } from "../queue/UsageQueueSheet";
import { RightHandMine } from "../right-hand/SettingsScreen";
import { Face } from "../shared/Face";
import { useDirectory, useMeId, useNow, useOrgId, useOwnerRoles, useOwnsAgent, useWhen } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { changesAgentAi, ownerNameIn, ownerRoleOf } from "../shared/owner";
import { useWaitingApprovals, useWorkingNow } from "../shared/queries";
import { useSheet } from "../shared/SheetHost";
import { SkyPage } from "../shared/SkyPage";
import { WaitingCard } from "../shared/WaitingCard";
import { useAgentProfileStatus, usePresenceOf } from "../status/hooks";
import { StatusCard } from "../status/StatusCard";
import { openAgentUsage } from "../usage/parts";
import { openAgentEdit } from "./AgentEditScreen";
import { openAgentEmail, useCopyAddress } from "./AgentEmailScreen";
import { AgentFacts } from "./AgentFacts";
import { AgentGate } from "./AgentGate";
import { agoOf, didLines, modelRow, profileAiRows, profileFormats, statusCardShown } from "./logic";
import { AgentHead, AgentHeadSmall } from "./page/AgentHead";
import { SKY, TAKES } from "./page/head";
import { useAgentPageMenu } from "./page/useAgentPageMenu";
import { openAgentView } from "./view-link";
import { AccessView } from "./views/AccessView";
import { MemoryView } from "./views/MemoryView";
import { agoShort, workTitle, workWhere } from "./work";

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
  const sheet = useSheet();
  const when = useWhen();
  const meId = useMeId();
  const org = useOrg().org;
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
  const work = useWorkingNow().filter((w) => w.agentId === id);
  const asking = useWaitingApprovals().filter((a) => a.agentId === id);
  // On a billing hold an AI comes after the plan: no row to connect one.
  const held = usePlanHold(orgId, org) !== null;
  const aiStatus = useAiStatus(orgId);
  const noAi = !held && aiStateOf(aiStatus.data, id) === "no_ai";
  // Its own account signed out: said with the account's name, and whether another one thinks for it meanwhile.
  const signedOut = !held && aiStatus.data?.agents.some((a) => a.agentId === id && a.signedOut);
  const waitingNow = asking[0];
  const sky = useAgentSky(agentLook(agent).color);
  const actions = useAgentPageMenu(id);
  const head = useCallback((at: ArtPlace, arrived: boolean) => <AgentHead id={id} at={at} arrived={arrived} />, [id]);
  const name = agent?.name ?? detail.data?.name ?? "";
  // A role that answers for it (ADR 0085, addendum of 2026-11-21): its name stands where the person's would.
  const ownerRoles = useOwnerRoles();
  const ownerRole = ownerRoleOf(agent, ownerRoles);
  const owner = ownerNameIn(agent, dir.memberById, ownerRoles);
  const owns = useOwnsAgent();
  const mine = owns(agent);
  const busy = work.length > 0;
  // Its presence (ADR 0084): the badge, and the card with what it does where nothing else here says it.
  const status = useAgentProfileStatus(id, name);
  const statusLine = usePresenceOf().agent(id)?.status?.status ?? null;
  const inCall = useInCallText("agent", id);
  // Its owner or who manages it (the server's `canManage`: "Editar qualquer agente" where it reaches).
  const decides = mine || managesAgent(agent);
  // The request in the card above leaves the list, so it is said once.
  const did = didLines(forYou.data?.items).filter(
    (l) => !(waitingNow && l.href?.kind === "approval" && l.href.id === waitingNow.id),
  );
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

  // What it is on now, each thing said once: the request waiting on you as its card (it leaves "What it did for
  // you"), its status card only where no job row or request says it, then the jobs themselves.
  const review = () => {
    if (waitingNow) router.push(`/approval/${waitingNow.id}`);
  };
  const showsStatus =
    Boolean(status?.card) && statusCardShown(statusLine, { working: busy, asking: asking.length > 0 });
  const nowBlock = (
    <>
      {signedOut ? (
        <View style={styles.block}>
          <SignedOutRows agentIds={[id]} />
        </View>
      ) : noAi ? (
        <View style={styles.block}>
          <GroupedList>
            <GroupedRow
              icon="bolt"
              label={t("noAi.agent", agentGrammar(agent?.name ?? ""))}
              labelLines={3}
              chevron
              onPress={() => openConnectAi({ agentId: id })}
            />
          </GroupedList>
        </View>
      ) : null}
      {waitingNow ? (
        <View style={styles.block}>
          <WaitingCard
            agentId={id}
            // No kind line, as the conversation's card: its title says what it asks, and its name is right above the
            // card, so its title leads it. A screen reader still hears what it is first (its label).
            title={approvalTitle(t, waitingNow)}
            // No deadline counts down on an approval (ADR 0273).
            action={{ label: t("mobile.chats.wait.review"), onPress: review }}
            onPress={review}
            accessibilityLabel={[t("ask.kind.approval"), approvalTitle(t, waitingNow)].join(", ")}
          />
        </View>
      ) : null}
      {inCall ? (
        <View style={styles.block}>
          <StatusCard icon="call" text={inCall} />
        </View>
      ) : null}
      {showsStatus && status?.card ? (
        <View style={styles.block}>
          <StatusCard icon={status.card.icon} text={status.card.text} note={status.card.note} />
        </View>
      ) : null}
      {status?.waiting ? (
        // Its place in the line, a row of the page as everything else here (it opens the line's sheet).
        <View style={styles.block}>
          <GroupedList>
            <GroupedRow
              icon="wait"
              label={t("queue.see")}
              more
              onPress={() => sheet.open(<UsageQueueSheet agentId={id} />)}
            />
          </GroupedList>
        </View>
      ) : null}
      {work.length > 0 ? (
        <>
          <GroupedHeader>{t("mobile.home.workingNow")}</GroupedHeader>
          {/* Each piece of its work led by its face in its aura (ADR 0084 §26), not a spinner in its colour. */}
          <GroupedList>
            {work.map((w) => (
              <GroupedRow
                key={w.key}
                leading={<Face who={{ type: "agent", id }} size={GROUPED_ROW.lead} mode="run" live={false} />}
                label={workTitle(t, w)}
                sub={[w.what ? workWhere(t, w) : null, agoShort(t, agoOf(w.since, now))].filter(Boolean).join(" · ")}
                chevron
                onPress={() =>
                  w.missionId ? router.push(`/mission/${w.missionId}`) : router.push(chatHref(w.channelId, w.threadId))
                }
              />
            ))}
          </GroupedList>
        </>
      ) : null}
    </>
  );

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
        <View style={styles.page}>
          {/* Its computer as any agent's: the viewer's own seat there. */}
          {details ? <AgentComputerCard agentId={id} style={styles.computer} /> : null}
          {nowBlock}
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
            {/* Its instructions, as any agent's: on "Editar", for whoever may change them. */}
            {decides || editsAgent(agent) ? (
              <GroupedRow
                icon="doc"
                label={t("agentPage.overview.does", agentGrammar(name))}
                chevron
                onPress={() => openAgentEdit(id)}
              />
            ) : null}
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
        </View>
      ) : details ? (
        // The web's card as the screen: what it is on, its computer, who may talk to it and who answers for it, then
        // Details as rows that open their own screens.
        <View style={styles.page}>
          {nowBlock}
          {/* Its computer right under what it is on, and what it keeps running there (ADR 0176); both only for
                whoever may watch its computer. */}
          <AgentComputerCard agentId={id} style={styles.computer} />
          <KeptRunningList agentId={id} />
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
        </View>
      ) : facts && agent ? (
        <View style={styles.page}>
          <AgentFacts
            agent={agent}
            detail={detail.data}
            owner={owner ?? null}
            thinks={thinks?.text ?? modelLabel(agent.model)}
          />
        </View>
      ) : (
        <View style={styles.page}>{nowBlock}</View>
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

const styles = StyleSheet.create({
  // The head, the computer, the views and the lists 24 apart: the same step between each block of the page.
  computer: { marginTop: 24 },
  page: { paddingHorizontal: SCREEN_X },
  block: { marginTop: 16 },
  apart: { marginTop: 24 },
});
