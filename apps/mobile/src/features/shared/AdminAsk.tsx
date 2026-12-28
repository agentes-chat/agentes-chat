import { type AdminAsk, type AppNotification, useAddChannelMember, useAskAdmins } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { useTranslation } from "react-i18next";
import { Button, GroupedList, GroupedRow, useToast } from "@/ui";
import { useOrgId } from "./hooks";

/** "Pedir a um admin" (the web's button), for a row or a line's action: sent to whoever may do it, once, and said so. */
export function useAskAdmin(ask: AdminAsk): { label: string; disabled: boolean; onPress: () => void } {
  const { t } = useTranslation();
  const toast = useToast();
  const send = useAskAdmins(useOrgId());
  return {
    label: t("adminAsk.ask"),
    disabled: send.isPending || send.isSuccess,
    onPress: () =>
      send.mutate(ask, {
        onSuccess: () => toast({ title: t("adminAsk.sent"), icon: "check" }),
        onError: (e) => toast({ title: errorText(t, e), icon: "x" }),
      }),
  };
}

export function AskAdminRow({ ask }: { ask: AdminAsk }) {
  return (
    <GroupedList>
      <GroupedRow icon="send" {...useAskAdmin(ask)} />
    </GroupedList>
  );
}

/** Under an inbox row asking to add an agent to a channel: Adicionar ao canal, right here (the row then resolves). */
export function AdminAskAdd({ n }: { n: AppNotification }) {
  const { t } = useTranslation();
  const toast = useToast();
  const add = useAddChannelMember(useOrgId());
  const { channelId, agentId } = n.source;
  if (n.latest.reason !== "channel_agent" || !channelId || !agentId || n.doneAt) return null;
  return (
    <Button
      variant="secondary"
      size="sm"
      label={t("mentions.add")}
      disabled={add.isPending}
      onPress={() =>
        add.mutate(
          { channelId, member: { agentId } },
          { onError: (err) => toast({ title: errorText(t, err), icon: "x" }) },
        )
      }
    />
  );
}
