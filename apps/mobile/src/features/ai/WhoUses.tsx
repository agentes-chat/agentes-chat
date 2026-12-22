import type { Agent } from "@agenteschat/client";
import { useAgentAi, useSetAccountPermissions, useWhoUses } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { firstName } from "@agenteschat/client/lib/format";
import {
  type AiSource,
  type PlanAi,
  WHO_SEARCH_FROM,
  type WhoAi,
  type WhoRow,
  type WhoStart,
  whoAction,
  whoAnswers,
  whoLine,
  whoName,
  whoSaid,
} from "@agenteschat/client/lib/who-uses";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  ACT_LINE,
  AgentAvatar,
  Button,
  EmptyState,
  GroupedList,
  GroupedRow,
  Icon,
  InfoHint,
  Locked,
  ProviderLogo,
  rowFace,
  SearchField,
  SkeletonList,
  Text,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { useBulkToast } from "../agents/bulk-toast";
import { usePersonalView } from "../settings/hooks";
import { LoadFailed, NoResults } from "../shared/FirstUse";
import { useDirectory, useMeId } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { ConnectScene } from "./ConnectScene";
import { CoverStep } from "./CoverStep";
import { whoUsesHref } from "./who-uses";

/*
 * "Quem usa esta IA?" on the phone, the web's one list that puts agents on an AI and takes them off it (ADR 0061,
 * addendum of 2026-12-21): the end of adding an AI, and a screen of its own from an account, a key or a computer's own
 * sign-in.
 */

/** Opens "Quem usa?" for an AI already there, the agents it is for checked. */
export const openWhoUses = (source: AiSource, agentIds: readonly string[] = []) =>
  router.push(whoUsesHref(source, agentIds) as never);

/**
 * The shared list (`useWhoUses`) with this screen's toast and its button's words. `finish` saves and says how it went
 * in one toast, with Desfazer; false: it failed, which it said.
 */
export function useWhoList(source: AiSource | null, start: WhoStart = "none") {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const who = useWhoUses(orgId, source, { start });
  const toast = useToast();
  const bulk = useBulkToast();
  const name = who.ai ? whoName(t, who.ai).inline : "";
  const count = who.added.length + who.removed.length;
  const finish = async () => {
    const { removed } = who;
    try {
      const { undo, ...went } = await who.save();
      const said = whoSaid(t, { ...went, removed, name });
      const title = said.done ?? said.missed;
      if (title)
        toast({
          title,
          ...(said.done && said.missed ? { subtitle: said.missed } : {}),
          icon: said.done ? "check" : "x",
          ...(undo ? { action: bulk.undo(undo) } : {}),
        });
      return true;
    } catch (e) {
      toast({ title: errorText(t, e), icon: "x" });
      return false;
    }
  };
  return { ...who, name, count, action: whoAction(t, who), finish };
}

export type WhoListState = ReturnType<typeof useWhoList>;

/** An AI's mark on the sky: its maker's, or a key. */
export const whoMark = (ai: WhoAi | null): ReactNode =>
  !ai ? undefined : "key" in ai ? (
    <Icon name="key" size={18} />
  ) : (
    <ProviderLogo
      id={"own" in ai ? (ai.own.provider ?? ai.own.kind) : (ai.account.provider ?? ai.account.kind)}
      size="sm"
    />
  );

/** A row's agent on the lists that check them. */
export const AgentLead = ({ agent }: { agent: Agent }) => (
  <AgentAvatar agent={{ ...agentLook(agent), id: agent.id }} size={rowFace(32)} live={false} />
);

/** "Selecionar todos" over a list with a check per agent: how many are checked, out of the ones it reaches. */
export function SelectAllRow({
  count,
  total,
  disabled,
  onChange,
}: {
  count: number;
  total: number;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <GroupedRow
      icon="members"
      label={t("aiFlow.selectAll")}
      sub={t("aiFlow.of", { count, total })}
      checked={total > 0 && count === total}
      many
      disabled={disabled}
      onPress={() => onChange(count < total)}
    />
  );
}

/**
 * The agents with a check each, "Selecionar todos" over them with how many are checked: those that use the AI first,
 * then those that can, then those that can't, dimmed with why. Under each name what it thinks with now, or where it
 * goes once unchecked. Many agents get a search, and "Selecionar todos" is then for the ones it shows.
 */
export function WhoList({ who }: { who: WhoListState }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const dir = useDirectory();
  const aiOf = useAgentAi(orgId);
  const [q, setQ] = useState("");
  if (who.loading) return <SkeletonList rows={4} />;
  if (who.error || who.missing) return <LoadFailed onRetry={who.retry} />;
  if (who.rows.length === 0) return <EmptyState size="panel" icon="members" title={t("aiFlow.noAgents")} />;
  const query = q.trim().toLowerCase();
  const shown = who.rows.filter((r) => !query || r.agent.name.toLowerCase().includes(query));
  const all = who.all(shown);
  const line = (r: WhoRow) => {
    const owner = r.agent.ownerUserId ? dir.memberById.get(r.agent.ownerUserId)?.name : undefined;
    const now = aiOf(t, r.agent);
    return whoLine(t, r, {
      now: now.none ? now.name : t("agentPage.work.brain.copy.now", { brain: now.text }),
      key: who.ai !== null && "key" in who.ai,
      owner: owner ? firstName(owner) : undefined,
    });
  };
  return (
    <Locked when={who.saving} style={styles.list}>
      {who.rows.length >= WHO_SEARCH_FROM ? (
        <SearchField raised value={q} onChangeText={setQ} placeholder={t("agentPage.work.brain.copy.search")} />
      ) : null}
      {shown.length === 0 ? (
        <NoResults
          title={t("agentPage.work.brain.copy.noMatch", { q: q.trim() })}
          label={t("filters.clearSearch")}
          onPress={() => setQ("")}
        />
      ) : (
        <GroupedList>
          {all.total > 1 ? (
            <SelectAllRow
              count={all.count}
              total={all.total}
              disabled={!all.free}
              onChange={(on) => who.setAll(shown, on)}
            />
          ) : null}
          {shown.map((r) => (
            <GroupedRow
              key={r.agent.id}
              leading={<AgentLead agent={r.agent} />}
              label={r.agent.name}
              sub={line(r)}
              subLines={2}
              checked={r.checked}
              many
              disabled={r.fixed}
              onPress={() => who.toggle(r.agent.id, !r.checked)}
            />
          ))}
        </GroupedList>
      )}
    </Locked>
  );
}

/**
 * Whom the agents going onto a plan answer there (`whoAnswers`), one line under the title: the words with the plan's
 * terms behind their ⓘ, and what opens the viewer's own account to the team in place. Alone in a personal workspace
 * there is nobody else to answer.
 */
export function PlanAnswers({ ai, agents, busy }: { ai: PlanAi; agents: readonly Agent[]; busy: boolean }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const meId = useMeId();
  const { solo } = usePersonalView();
  const toast = useToast();
  const save = useSetAccountPermissions(orgId);
  const [opened, setOpened] = useState(false);
  const says = whoAnswers(t, { ai, agents, meId: meId ?? "", opened });
  if (!says || solo) return null;
  const change = () => {
    if (!("account" in ai)) return;
    setOpened(true);
    save.mutate(
      {
        accountId: ai.account.id,
        permissions: { reply: { mode: says.on ? "owner" : "everyone", userIds: [], roleIds: [] } },
      },
      { onError: (e) => toast({ title: errorText(t, e), icon: "x" }) },
    );
  };
  return (
    <View style={[ACT_LINE.row, styles.answers]}>
      <View style={ACT_LINE.text}>
        <InfoHint name={says.about} text={says.text} variant="subhead">
          <Text variant="subhead" tone="muted">
            {says.line}
          </Text>
        </InfoHint>
      </View>
      {says.action ? (
        <Button
          variant="text"
          size="sm"
          label={says.action}
          loading={save.isPending}
          disabled={busy || save.isPending}
          onPress={change}
        />
      ) : null}
    </View>
  );
}

/**
 * "Quem usa X?": the agents it is for under the day and the AI's mark, whom they answer there, the list, and one button
 * that says how many it goes to. `added`: the AI was just added, so with nothing to change the button ends the flow
 * ("Concluir", or "Deixar de reserva" with nobody on it); over an AI already there it waits for a change. `name`: the AI
 * just added, until the list has it. `over`: what adding it left to say, over the list.
 */
export function WhoUsesStep({
  who,
  added = false,
  name = "",
  over,
  onEnd,
}: {
  who: WhoListState;
  added?: boolean;
  name?: string;
  over?: ReactNode;
  onEnd: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const picked = who.rows.filter((r) => r.checked).map((r) => r.agent);
  const cast = picked.length > 0 ? picked : who.rows.map((r) => r.agent);
  const called = who.name || name;
  const used = who.rows.some((r) => r.on);
  const finish = async () => {
    if (who.count === 0)
      toast({ title: t(used ? "aiFlow.connected" : "aiFlow.spareSaved", { name: called }), icon: "check" });
    else if (!(await who.finish())) return;
    onEnd();
  };
  const failed = Boolean(who.error) || who.missing;
  return (
    <CoverStep
      scene={(y, height) => <ConnectScene y={y} height={height} agents={cast} mark={whoMark(who.ai)} day />}
      title={called ? t("aiFlow.who", { name: called }) : t("mobile.ai.whoUses")}
      line={
        !who.loading && who.ai && !("key" in who.ai) ? (
          <PlanAnswers ai={who.ai} agents={picked} busy={who.saving} />
        ) : null
      }
      fields
      day
      {...(failed
        ? {}
        : {
            foot: (
              <Button
                variant="primary"
                wide
                label={
                  !added || who.loading || who.count > 0 ? who.action : t(used ? "connectAi.done" : "aiFlow.spare")
                }
                loading={who.saving}
                disabled={who.loading || who.saving || (!added && who.count === 0)}
                onPress={() => void finish()}
              />
            ),
          })}
    >
      {over}
      <WhoList who={who} />
    </CoverStep>
  );
}

/** "Quem usa X?" of an AI already there, from its address (`whoSourceOf`). */
export function WhoUsesScreen({ source, agentIds }: { source: AiSource | null; agentIds: readonly string[] }) {
  const who = useWhoList(source, agentIds.length > 0 ? agentIds : "none");
  return <WhoUsesStep who={who} onEnd={() => router.back()} />;
}

const styles = StyleSheet.create({
  list: { gap: SPACE[4] },
  answers: { alignItems: "center", columnGap: SPACE[2], rowGap: SPACE[1] },
});
