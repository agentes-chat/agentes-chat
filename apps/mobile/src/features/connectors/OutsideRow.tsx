import { useOpenToOutside } from "@agenteschat/client";
import { type ConnectedItem, outsideSetting } from "@agenteschat/client/lib/connected";
import { useTranslation } from "react-i18next";
import { GroupedRow } from "@/ui";
import { useErrorToast, useOrgId } from "../shared/hooks";

/**
 * "Conversas de fora podem ler" (ADR 0294), for an app that keeps other people's records: whether agents answering
 * customers, emails and webhooks read it unasked, saved at once by an admin who may change the connection. A server that limits
 * such reads itself says so instead of the switch. The web's `OutsideRow` in ConnectorDialog.
 */
export function OutsideRow({ item, editable }: { item: ConnectedItem; editable: boolean }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const save = useOpenToOutside(orgId);
  const failed = useErrorToast();
  const setting = outsideSetting(item);
  if (!setting) return null;
  const title = t("connectors.outside.title");
  if (setting.scoped) {
    return <GroupedRow label={title} labelLines={0} sub={t("connectors.outside.scoped")} subLines={0} />;
  }
  const on = save.isPending ? !setting.on : setting.on;
  return (
    <GroupedRow
      label={title}
      labelLines={0}
      toggle={on}
      disabled={!editable || save.isPending}
      onPress={() => save.mutate({ id: item.id, open: !setting.on }, { onError: failed })}
      hint={{ name: t("common.about", { label: title }), text: t("connectors.outside.help") }}
    />
  );
}
