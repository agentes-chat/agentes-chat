import {
  type Agent,
  type AgentEmailItem,
  type AgentEmailPage,
  ApiError,
  keys,
  useAgentEmail,
  useAgentEmailSettings,
  useAgentEmailThread,
} from "@agenteschat/client";
import { editsAgent, mayAsk, writesDm } from "@agenteschat/client/lib/audience";
import { formatBytes } from "@agenteschat/client/lib/files";
import { isolate } from "@agenteschat/client/lib/format";
import { type InfiniteData, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  GroupedList,
  LineIcon,
  MEDIA_ROW,
  MediaRow,
  Notice,
  PersonAvatar,
  SkeletonList,
  Text,
} from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { useOpenDm } from "../new/useOpenDm";
import { Gap, SettingsPage } from "../settings/parts";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, useRefetchOnReturn, useWhen } from "../shared/hooks";
import { type EmailNames, itemMarks } from "./agent-email";

/** Opens one conversation of an agent's email. */
export const openAgentEmailThread = (id: string, thread: string) =>
  router.push({ pathname: "/agent-email-thread/[id]", params: { id, thread } });

/**
 * One conversation of an agent's email (ADR 0333), the oldest email first: who wrote, to whom and when, its words, its
 * files' names, and how each of the agent's own went out. What strangers wrote is drawn as plain text: no HTML, no
 * live link, no picture. "Ask Ada about this" opens our conversation with it, the subject already in the message.
 */
export function AgentEmailThreadScreen({ id, thread: threadId }: { id: string; thread: string }) {
  const { t } = useTranslation();
  const { orgId, org } = useOrg();
  const qc = useQueryClient();
  const dir = useDirectory();
  const agent = dir.agentById.get(id);
  const reads = Boolean(agent?.email) && editsAgent(agent);
  const thread = useAgentEmailThread(orgId, id, reads ? threadId : null);
  const settings = useAgentEmailSettings(orgId, id, reads);
  // Its line in a list knows what its emails don't: that it waits on a person, or that the answer failed. An old one is
  // past the first page of them all: then it is with those that wait, or in the search it was opened from.
  const newest = useAgentEmail(orgId, id, { enabled: reads });
  const waiting = useAgentEmail(orgId, id, { filter: "waiting", enabled: reads });
  const cached = qc
    .getQueriesData<InfiniteData<AgentEmailPage>>({ queryKey: keys.agentEmail(orgId, id) })
    .map(([, data]) => data);
  const row = [newest.data, waiting.data, ...cached]
    .flatMap((list) => list?.pages ?? [])
    .flatMap((page) => page.threads)
    .find((one) => one.id === threadId);
  // The thread and the lists its line comes from: an answer given elsewhere takes the notice away.
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: keys.agentEmail(orgId, id) }), [qc, orgId, id]);
  useRefetchOnReturn(refresh);
  const openDm = useOpenDm();
  const title = t("mobile.agentMail.title");
  if (!agent || !reads)
    return (
      <SettingsPage title={title}>
        {dir.loading ? <SkeletonList rows={3} /> : <EmptyState size="page" icon="mail" title={t("common.gone")} />}
      </SettingsPage>
    );
  // Email is erased in time: an old link finds none, and trying again brings nothing back.
  const gone = thread.error instanceof ApiError && thread.error.status === 404;
  const conversation = gone ? undefined : thread.data;
  const subject = conversation?.subject || t("approval.email.noSubject");
  const names: EmailNames = { name: agent.name, org: org?.name ?? "", writers: settings.data?.writers };
  const asks = conversation && mayAsk(org, agent) && writesDm(org, agent);
  return (
    <SettingsPage
      title={title}
      onRefresh={refresh}
      {...(asks
        ? {
            bottom: (
              <Button
                variant="primary"
                wide
                wrap
                label={t("mobile.agentMail.thread.ask", { name: agent.name })}
                onPress={() =>
                  void openDm(
                    { agentId: id },
                    { compose: true, push: true, text: t("mobile.agentMail.thread.askDraft", { subject }) },
                  )
                }
              />
            ),
          }
        : {})}
    >
      {conversation ? (
        <>
          <Text variant="title2" accessibilityRole="header" selectable style={styles.subject}>
            {subject}
          </Text>
          {row?.state === "waiting" ? (
            <>
              <Gap />
              <Notice
                icon="wait"
                style={styles.notice}
                action={{
                  label: t("mobile.agentMail.thread.seeRequest"),
                  onPress: () => router.push({ pathname: "/activity", params: { filter: "waiting" } }),
                }}
              >
                <Text variant="small" tone="ink2">
                  {t("mobile.agentMail.thread.waits", { name: agent.name })}
                </Text>
              </Notice>
            </>
          ) : null}
          {conversation.items.map((item, i, all) => (
            <View key={item.id}>
              <Gap />
              <GroupedList>
                <EmailCard
                  item={item}
                  agent={agent}
                  names={names}
                  answers={all.slice(0, i).some((before) => before.direction === "in")}
                  failed={row?.reason === "run_failed" && i === all.length - 1}
                />
              </GroupedList>
            </View>
          ))}
        </>
      ) : gone ? (
        <EmptyState size="page" icon="mail" title={t("common.gone")} />
      ) : thread.isError ? (
        <LoadFailed onRetry={() => void thread.refetch()} />
      ) : (
        <SkeletonList rows={3} />
      )}
    </SettingsPage>
  );
}

/**
 * One email. One held for safety gives its sender and why, never its words. `answers`: something came in before it.
 * `failed`: the agent's work on it ended in an error.
 */
function EmailCard({
  item,
  agent,
  names,
  answers,
  failed,
}: {
  item: AgentEmailItem;
  agent: Agent;
  names: EmailNames;
  answers: boolean;
  failed: boolean;
}) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const when = useWhen();
  const dir = useDirectory();
  const ours = item.direction === "out";
  const name = ours ? agent.name : item.fromName?.trim();
  const who = name || item.fromAddress;
  const marks = itemMarks(t, item, { answers, nameOf: (userId) => dir.memberById.get(userId)?.name ?? null }, names);
  if (failed)
    marks.push({ icon: "info", text: t("mobile.agentMail.runFailed", { name: agent.name }), tone: "neutral" });
  return (
    <View style={styles.email}>
      <MediaRow
        face={
          ours ? (
            <AgentFace agentId={agent.id} size={MEDIA_ROW.card.face} live={false} />
          ) : (
            <PersonAvatar name={who} size={MEDIA_ROW.card.face} />
          )
        }
        name={who}
      >
        <View>
          {/* With no name of its own, the address is the name already. */}
          {ours || name ? (
            <Text variant="footnote" selectable>
              {ours ? t("mobile.agentMail.thread.to", { people: item.to.join(", ") }) : item.fromAddress}
            </Text>
          ) : null}
          {item.cc.length > 0 ? (
            <Text variant="footnote" selectable>
              {t("mobile.agentMail.thread.cc", { people: item.cc.join(", ") })}
            </Text>
          ) : null}
          <Text variant="footnote">{`${when.day(item.at)} · ${when.time(item.at)}`}</Text>
        </View>
      </MediaRow>
      {item.text ? (
        <Text variant="body" selectable>
          {item.text}
        </Text>
      ) : null}
      {item.attachments.map((file, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: an email's files in their order, two may share a name
        <View key={i} style={styles.line}>
          <LineIcon name="file" variant="small" size={15} color={c.muted} />
          <Text variant="small" style={styles.grow}>
            {`${isolate(file.name)} · ${formatBytes(i18n.language, file.size)}`}
          </Text>
        </View>
      ))}
      {marks.map((mark) => (
        <View key={mark.text} style={styles.line}>
          <LineIcon name={mark.icon} variant="small" size={15} color={mark.tone === "danger" ? c.danger : c.muted} />
          <Text variant="small" tone={mark.tone === "danger" ? "danger" : "muted"} style={styles.grow}>
            {mark.text}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  subject: { paddingHorizontal: SPACE[4], paddingTop: SPACE[4] },
  notice: { marginBottom: 0 },
  email: { padding: SPACE[4], gap: SPACE[3] },
  line: { flexDirection: "row", gap: SPACE[2] },
  grow: { flex: 1, minWidth: 0 },
});
