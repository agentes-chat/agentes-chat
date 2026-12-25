import {
  type Agent,
  keys,
  useAgentDetail,
  useAgentForYou,
  useAiStatus,
  useApi,
  useDms,
  useModelLabel,
  useModels,
  useRoles,
  useUsage,
} from "@agenteschat/client";
import { seesFactsOnly } from "@agenteschat/client/lib/agent-facts";
import { approvalTitle } from "@agenteschat/client/lib/approval-words";
import {
  audienceOf,
  audienceSummary,
  canTalk,
  editsAgent,
  managesAgent,
  planKeepsOut,
  seesDetails,
  writesDm,
} from "@agenteschat/client/lib/audience";
import { agentThinks } from "@agenteschat/client/lib/brain";
import { modelUnpriced } from "@agenteschat/client/lib/endpoints";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { aiStateOf } from "@agenteschat/client/lib/no-ai";
import { apiModelName, autoMakerOf } from "@agenteschat/client/lib/providers";
import { isRightHand, tellsNameStory } from "@agenteschat/client/lib/right-hand";
import { useQueryClient } from "@tanstack/react-query";
import { HeaderHeightContext } from "expo-router/react-navigation";
import { useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import Animated, {
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { useOrg } from "@/providers/org";
import {
  AgentAvatar,
  type AgentLookInput,
  type BadgePresence,
  Button,
  GROUPED_ROW,
  GroupedFooter,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  type GroupedRowProps,
  haptics,
  LivePause,
  ProviderLogo,
  ROW_ICON,
  RoleMark,
  SCREEN_X,
  Sky,
  Text,
  useTheme,
  WithPresence,
} from "@/ui";
import { CoverBarBackdrop, CoverParallax, useCoverScroll, useScrollFade } from "@/ui/cover";
import { router } from "@/ui/navigation";
import { useReadableSide } from "@/ui/pane";
import { closeWaitingRows } from "@/ui/swipe-open";
import { openAgentAi } from "../ai/AgentAiScreen";
import { openConnectAi } from "../ai/NoAiCard";
import { usePlanHold } from "../ai/parts";
import { SignedOutRows } from "../ai/SignedOutRows";
import { useInCallText } from "../calls/entry";
import { AgentPlanOwnerOnly } from "../chat/PlanOwnerOnly";
import { AgentNoDm, LetMeTalkButton } from "../chat/ReachLines";
import { AgentComputerCard } from "../computer/AgentComputerRow";
import { KeptRunningList } from "../computer/KeptRunning";
import { chatHref } from "../links/logic";
import { UsageQueueSheet } from "../queue/UsageQueueSheet";
import { openRightHandSettings, RightHandMine } from "../right-hand/SettingsScreen";
import { agentBadgeInset, Face } from "../shared/Face";
import {
  useColors,
  useDirectory,
  useErrorToast,
  useMeId,
  useNow,
  useOrgId,
  useOwnerRoles,
  useOwnsAgent,
  usePushEnded,
  useWhen,
} from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { changesAgentAi, ownerNameIn, ownerRoleOf } from "../shared/owner";
import { PushedHeader } from "../shared/parts";
import { useWaitingApprovals, useWorkingNow } from "../shared/queries";
import { useSheet } from "../shared/SheetHost";
import { WaitingCard } from "../shared/WaitingCard";
import { useAgentProfileStatus, usePresenceOf } from "../status/hooks";
import { StatusCard } from "../status/StatusCard";
import { openAgentUsage } from "../usage/parts";
import { openAgentEdit } from "./AgentEditScreen";
import { openAgentEmail, useCopyAddress } from "./AgentEmailScreen";
import { AgentFacts } from "./AgentFacts";
import { AgentGate } from "./AgentGate";
import { agoOf, didLines, modelRow, plainRole, profileAiRows, profileFormats, statusCardShown } from "./logic";
import { openAgentView } from "./view-link";
import { AccessView } from "./views/AccessView";
import { MemoryView } from "./views/MemoryView";
import { agoShort, workTitle, workWhere } from "./work";

/** A row left open on its key closes as the page moves. */
const onDrag = () => void closeWaitingRows();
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
  const api = useApi();
  const qc = useQueryClient();
  const dir = useDirectory();
  const c = useColors();
  const failed = useErrorToast();
  const sheet = useSheet();
  const when = useWhen();
  const meId = useMeId();
  const org = useOrg().org;
  const insets = useSafeAreaInsets();
  const now = useNow();
  // The cover's sky lags behind the scroll and stretches on pull; the agent fades as it nears the bar.
  const { y, onScroll } = useCoverScroll();
  // Where the bar ends: the stack's own measure (Android's toolbar is taller than iOS's bar, a pane's bar is its own),
  // read without `useHeaderHeight`, which throws where no stack's header is (iOS's peek): there the iPhone's bar.
  const barBottom = useContext(HeaderHeightContext) || insets.top + PEEK_BAR;
  const underBar = AVATAR_TOP - barBottom;
  // On a large screen the card keeps to the readable column under its sky, which runs edge to edge (ADR 0212).
  const side = useReadableSide();
  const sides = side > 0 ? { paddingHorizontal: SCREEN_X + side } : null;
  // The bar's title is the system's own words: none while the cover shows the name, the name once it has gone under
  // the bar (a view of our own there sat in a glass capsule of its own on iOS 26, the page showing through it). Set
  // when the scroll crosses that line, never per frame.
  const [named, setNamed] = useState(false);
  useAnimatedReaction(
    () => y.value > underBar + NAME_UNDER_BAR,
    (now, before) => {
      if (now !== before) scheduleOnRN(setNamed, now);
    },
    [underBar],
  );
  const agent = dir.agentById.get(id);
  const emailRow = useAgentEmailRow(agent);
  const models = useModels();
  // Someone it doesn't answer (not its owner, not an admin) sees only its public card: no tools, memory or month.
  const details = seesDetails(agent);
  // A teammate's private agent seen through "Editar agentes": its facts, nothing of how it works.
  const facts = seesFactsOnly(agent);
  // The team's right hand (ADR 0137): what it is and how it works, its model, Configurar for who manages agents.
  const rightHand = isRightHand(agent);
  // The cover's sky and the face come alive once the push has ended: the slide has the threads to itself.
  const arrived = usePushEnded();
  // A hello when its profile opens (a rare, small moment): it smiles once, unless it is at work.
  const hello = useHello(arrived);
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
  const look = agentLook(agent);
  const name = agent?.name ?? detail.data?.name ?? "";
  // The person asked for access; a role that answers for it (ADR 0085, addendum of 2026-11-21) has nobody to write
  // to, and its name stands where the person's would.
  const ownerId = agent?.ownerUserId ?? null;
  const ownerRoles = useOwnerRoles();
  const ownerRole = ownerRoleOf(agent, ownerRoles);
  const owner = ownerNameIn(agent, dir.memberById, ownerRoles);
  const owns = useOwnsAgent();
  const mine = owns(agent);
  const roleName = (agent?.role || detail.data?.role || "").trim();
  const plain = plainRole(agent?.instructions || detail.data?.instructions);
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
  // "Chat" and "Ask for access": a conversation already known here opens on the tap; else the server opens it while
  // the button spins, and a second tap meanwhile does nothing. Pushed over the profile, which back returns to (the
  // shared `useOpenDm` empties the stack first, for the New sheet).
  const dms = useDms(orgId);
  const [opening, setOpening] = useState(false);
  const openDm = (to: { agentId: string } | { userId: string } = { agentId: id }) => {
    if (opening) return;
    const known = dms.data?.find((d) =>
      "agentId" in to
        ? d.with.type === "agent" && d.with.id === to.agentId
        : d.with.type === "person" && d.with.id === to.userId,
    );
    if (known) {
      router.push(chatHref(known.channelId));
      return;
    }
    setOpening(true);
    api.dms
      .open(orgId, to)
      .then(({ channelId }) => {
        void qc.invalidateQueries({ queryKey: keys.dms(orgId) });
        router.push(chatHref(channelId));
      })
      .catch(failed)
      .finally(() => setOpening(false));
  };

  // The right hand's one role name, as its row in Conversas and its conversation's header say it.
  const roleLine = rightHand
    ? t("rightHand.labelCapitalized")
    : [
        // Its @ and role, as the web's card; what it does only where it has no role.
        agent?.handle ? `@${agent.handle}` : null,
        roleName || plain || null,
        facts ? t("agentPage.facts.private") : null,
      ]
        .filter(Boolean)
        .join(" · ");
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

  // The page has no message field at its foot: a conversation with it opens from the conversations and its face in
  // them. Asking for access stays a button.
  const talksHere = details || !ownerId;
  // My roles don't write to agents in DMs (ADR 0085 addendum of 2026-12-02): the way to its channel instead of the field.
  const noDm = Boolean(agent) && canTalk(agent) && !writesDm(org, agent);
  // Its audience takes me, but its plan answers only its owner: said in place of the field, with the way out.
  const planOnly = Boolean(planKeepsOut(agent));
  // Its person changes its look; who edits it, its role and instructions; who manages it, everything ("Editar", as the
  // web's Configurações). The right hand's settings open for everyone: each person has their own there.
  const edit = rightHand
    ? { label: t("rightHand.profile.configure"), onPress: openRightHandSettings }
    : (decides || editsAgent(agent)) && agent
      ? { label: t("agent.edit"), onPress: () => openAgentEdit(id) }
      : null;

  return (
    <View style={[styles.screen, { backgroundColor: c.grouped }]}>
      <Animated.ScrollView
        onScroll={onScroll}
        scrollEventThrottle={16}
        onScrollBeginDrag={onDrag}
        // The browser card's own text field: its buttons and the page take a tap with the keyboard up.
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={{ paddingBottom: insets.bottom + 40 }}
      >
        <View style={styles.cover}>
          <LivePause paused={!arrived}>
            <CoverParallax y={y} style={StyleSheet.absoluteFill}>
              <Sky color={look.color} depth={1} style={StyleSheet.absoluteFill} />
            </CoverParallax>
            <CoverFace
              look={look}
              busy={busy}
              hello={hello}
              presence={status?.presence}
              label={status?.line}
              y={y}
              underBar={underBar}
            />
          </LivePause>
        </View>
        <View style={[styles.prof, sides]}>
          <Text variant="display2" style={styles.center}>
            {name}
          </Text>
          {roleLine ? (
            <Text variant="small" tone="muted" numberOfLines={2} style={styles.center}>
              {roleLine}
            </Text>
          ) : null}
          {/* Asking for access stays one action under the name; talking is the message field at the foot. */}
          {talksHere ? null : ownerId ? (
            <View style={styles.acts}>
              <Button
                variant="primary"
                label={
                  facts && dir.memberById.get(ownerId)
                    ? t("agentPage.facts.ask", { owner: dir.memberById.get(ownerId)?.name })
                    : t("profile.askAccess")
                }
                loading={opening}
                onPress={() => openDm({ userId: ownerId })}
              />
            </View>
          ) : null}
          {agent?.canTalk === false && !facts ? (
            // 16 to the button under it ("Let me talk to"), as far as the card under that.
            <Text variant="small" tone="muted" style={[styles.center, styles.beforeAct]}>
              {details ? t("mobile.agent.cantTalk") : t("profile.detailsHidden", agentGrammar(name))}
            </Text>
          ) : null}
          {agent ? <LetMeTalkButton agent={agent} /> : null}
          {agent && noDm ? <AgentNoDm agent={agent} /> : null}
          {agent && planOnly && !noDm ? <AgentPlanOwnerOnly agent={agent} /> : null}
        </View>

        {rightHand && agent ? (
          <View style={[styles.page, sides]}>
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
          <View style={[styles.page, sides]}>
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
          <View style={[styles.page, sides]}>
            <AgentFacts
              agent={agent}
              detail={detail.data}
              owner={owner ?? null}
              thinks={thinks?.text ?? modelLabel(agent.model)}
            />
          </View>
        ) : (
          <View style={[styles.page, sides]}>{nowBlock}</View>
        )}
      </Animated.ScrollView>
      {/* What the clear bar becomes behind the name once the cover is under it (the system draws it on iOS 26). */}
      <CoverBarBackdrop y={y} from={underBar - 30} to={underBar + 70} height={barBottom} />
      <PushedHeader
        // The bar has no title while the cover shows: the face and the name fade in as the cover's leave under it.
        title={named ? name : ""}
        plate
        solid={false}
        // "Editar" (`edit`) opens a screen: the bar's word on iOS, Material's edit icon button on Android (a word there
        // saves).
        {...(edit
          ? EDIT_ICON
            ? { actions: [{ icon: "pen" as const, sf: "pencil" as const, ...edit }] }
            : { action: { ...edit, opens: true } }
          : {})}
      />
    </View>
  );
}

/**
 * The agent on its cover, smiling once as the profile opens unless it is at work (`hello`). It answers a touch:
 * startled for a moment, a small hop, then a smile, and back to itself. Its presence is the badge; a screen reader
 * hears it in words, with why. It fades as the cover scrolls under the bar.
 */
function CoverFace({
  look,
  busy,
  hello,
  presence,
  label,
  y,
  underBar,
}: {
  look: AgentLookInput;
  busy: boolean;
  hello: boolean;
  presence: BadgePresence | null | undefined;
  label: string | undefined;
  /** The cover's scroll, and how far it goes before the face reaches the bar: it fades there. */
  y: SharedValue<number>;
  underBar: number;
}) {
  const { motion: m, reducedMotion } = useTheme();
  const fade = useScrollFade(y, underBar - 30, underBar + 70);
  const [mood, setMood] = useState<"surprised" | "happy" | null>(null);
  const hop = useSharedValue(1);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(
    () => () => {
      for (const timer of timers.current) clearTimeout(timer);
    },
    [],
  );
  const hopped = useAnimatedStyle(() => ({ transform: [{ scale: hop.get() }] }));
  const touch = () => {
    haptics.light();
    for (const timer of timers.current) clearTimeout(timer);
    setMood("surprised");
    if (!reducedMotion)
      hop.set(withSequence(withTiming(0.9, { duration: m.fast, easing: m.easeOut }), withSpring(1, m.bounce)));
    timers.current = [
      setTimeout(() => setMood("happy"), STARTLED_MS),
      setTimeout(() => setMood(null), STARTLED_MS + HELLO_MS),
    ];
  };
  const expression = mood ?? (hello && !busy ? "happy" : undefined);
  return (
    <Animated.View style={fade} {...(label ? { accessible: true, accessibilityLabel: label } : {})}>
      <Pressable accessible={false} onPress={touch}>
        <Animated.View style={hopped}>
          <WithPresence size={FACE} presence={presence} inset={agentBadgeInset(look, FACE)}>
            <AgentAvatar
              agent={look}
              size={FACE}
              mode={busy ? "run" : "idle"}
              {...(expression ? { expression } : {})}
            />
          </WithPresence>
        </Animated.View>
      </Pressable>
    </Animated.View>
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

const ANDROID = Platform.OS === "android";
/** A bar's word that opens a screen ("Editar", "Configurar") is Material's edit icon button on Android. */
const EDIT_ICON = ANDROID;

/** How long the face holds its smile when the profile opens, and after a touch. */
const HELLO_MS = 900;
/** How long a touched face stays startled before it smiles. */
const STARTLED_MS = 280;

/** True for a moment after the profile has come in (`arrived`): the face's hello. */
function useHello(arrived: boolean) {
  const [on, setOn] = useState(true);
  useEffect(() => {
    if (!arrived) return;
    const off = setTimeout(() => setOn(false), HELLO_MS);
    return () => clearTimeout(off);
  }, [arrived]);
  return on;
}

/** Height of the sky cover, the bar's area included. */
const COVER_HEIGHT = 250;
/** The agent's face, unframed, and the room under it at the cover's foot. */
const FACE = 96;
const COVER_FOOT = 14;
/** Where the agent's top sits in the cover. */
const AVATAR_TOP = COVER_HEIGHT - COVER_FOOT - FACE;
/** The bar's height where no stack measures one (a peek, which has no bar): the iPhone's. */
const PEEK_BAR = 44;
/** The face beside the name in the bar. */
/** How far the name scrolls past the bar's foot before the bar takes it as its title. */
const NAME_UNDER_BAR = 70;

const styles = StyleSheet.create({
  screen: { flex: 1 },
  // Not clipped: on a pull the sky grows up into the gap above the content.
  cover: { height: COVER_HEIGHT, alignItems: "center", justifyContent: "flex-end", paddingBottom: COVER_FOOT },
  // Face, name 28, what it does 15: 8 apart; the buttons 16 under them. At the page's sides, as everything under it.
  prof: { paddingHorizontal: SCREEN_X, gap: 8 },
  center: { textAlign: "center" },
  // Chat alone, centered under the words at its own width; 16 under them (8 of `prof` and 8 here).
  acts: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, marginTop: 8 },
  // The head, the computer, the views and the lists 24 apart: the same step between each block of the page.
  computer: { marginTop: 24 },
  page: { paddingHorizontal: SCREEN_X },
  block: { marginTop: 16 },
  beforeAct: { marginBottom: 8 },
  apart: { marginTop: 24 },
});
