import { type Agent, type AgentEmailItem, useAgentEmailSettings, useAgentEmailThread } from "@agenteschat/client";
import { editsAgent, mayAsk, writesDm } from "@agenteschat/client/lib/audience";
import { formatBytes } from "@agenteschat/client/lib/files";
import { whenAt } from "@agenteschat/client/lib/format";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, EmptyState, GroupedList, LineIcon, PersonAvatar, SkeletonList, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { SPACE } from "@/ui/rhythm";
import { useOpenDm } from "../new/useOpenDm";
import { Gap, SettingsPage } from "../settings/parts";
import { AgentFace } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, useRefetchOnReturn } from "../shared/hooks";
import { type EmailNames, itemMark } from "./agent-email";

const FACE = 36;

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
  const agent = useDirectory().agentById.get(id);
  const reads = Boolean(agent?.email) && editsAgent(agent);
  const thread = useAgentEmailThread(orgId, id, reads ? threadId : null);
  const settings = useAgentEmailSettings(orgId, id, reads);
  useRefetchOnReturn(thread.refetch);
  const openDm = useOpenDm();
  const title = t("mobile.agentMail.title");
  if (!agent || !reads)
    return (
      <SettingsPage title={title}>
        <EmptyState size="page" icon="mail" title={t("common.gone")} />
      </SettingsPage>
    );
  const subject = thread.data?.subject || t("mobile.agentMail.thread.noSubject");
  const names: EmailNames = { name: agent.name, workspace: org?.name ?? "", writers: settings.data?.writers };
  const asks = thread.data && mayAsk(org, agent) && writesDm(org, agent);
  return (
    <SettingsPage
      title={title}
      onRefresh={() => thread.refetch()}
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
      {thread.data ? (
        <>
          <Text variant="title2" accessibilityRole="header" selectable style={styles.subject}>
            {subject}
          </Text>
          {thread.data.items.map((item) => (
            <View key={item.id}>
              <Gap />
              <GroupedList>
                <EmailCard item={item} agent={agent} names={names} />
              </GroupedList>
            </View>
          ))}
        </>
      ) : thread.isError ? (
        <LoadFailed onRetry={() => void thread.refetch()} />
      ) : (
        <SkeletonList rows={3} />
      )}
    </SettingsPage>
  );
}

/** One email. One held for safety gives its sender and why, never its words. */
function EmailCard({ item, agent, names }: { item: AgentEmailItem; agent: Agent; names: EmailNames }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const dir = useDirectory();
  const ours = item.direction === "out";
  const who = ours ? agent.name : item.fromName?.trim() || item.fromAddress;
  const approver =
    item.sentBy && item.sentBy !== "itself" ? (dir.memberById.get(item.sentBy.userId)?.name ?? null) : null;
  const mark = itemMark(t, item, approver, names);
  const color = mark?.tone === "danger" ? c.danger : c.muted;
  return (
    <View style={styles.email}>
      <View style={styles.head}>
        {ours ? <AgentFace agentId={agent.id} size={FACE} live={false} /> : <PersonAvatar name={who} size={FACE} />}
        <View style={styles.who}>
          <Text variant="body" style={styles.strong}>
            {who}
          </Text>
          <Text variant="footnote" selectable>
            {ours ? t("mobile.agentMail.thread.to", { address: item.to.join(", ") }) : item.fromAddress}
          </Text>
          {item.cc.length > 0 ? (
            <Text variant="footnote" selectable>
              {t("mobile.agentMail.thread.copyTo", { address: item.cc.join(", ") })}
            </Text>
          ) : null}
          <Text variant="footnote">{whenAt(t, i18n.language, item.at)}</Text>
        </View>
      </View>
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
            {`${file.name} · ${formatBytes(i18n.language, file.size)}`}
          </Text>
        </View>
      ))}
      {mark ? (
        <View style={styles.line}>
          <LineIcon name={mark.icon} variant="small" size={15} color={color} />
          <Text variant="small" tone={mark.tone === "danger" ? "danger" : "muted"} style={styles.grow}>
            {mark.text}
          </Text>
        </View>
      ) : null}
      {item.state === "held" ? (
        <Text variant="small">{t("mobile.agentMail.thread.unread", { name: agent.name })}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  subject: { paddingHorizontal: SPACE[4], paddingTop: SPACE[4] },
  email: { padding: SPACE[4], gap: SPACE[3] },
  head: { flexDirection: "row", gap: SPACE[3] },
  who: { flex: 1, minWidth: 0 },
  strong: { fontWeight: "600" },
  line: { flexDirection: "row", gap: SPACE[2] },
  grow: { flex: 1, minWidth: 0 },
});
