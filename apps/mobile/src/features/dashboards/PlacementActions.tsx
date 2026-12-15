import { useDashboard, useDashboards, useHomeDashboard, useSaveLayout, type WidgetDetail } from "@agenteschat/client";
import { useTranslation } from "react-i18next";
import { GroupedList, GroupedRow, useToast } from "@/ui";
import { useFailed } from "../routines/hooks";
import { useOrgId } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { goBack } from "../shared/parts";
import { HOME } from "./logic";
import { placementChange } from "./placements";
export function PlacementActions({ widget, from }: { widget: WidgetDetail; from?: string | undefined }) {
  const orgId = useOrgId();
  const { t } = useTranslation();
  const toast = useToast();
  const failed = useFailed();
  const save = useSaveLayout(orgId);
  const home = useHomeDashboard(orgId);
  const origin = useDashboard(orgId, from === HOME || from === widget.dashboardId ? null : from);
  const list = useDashboards(orgId);
  const board = from === HOME ? home.data : origin.data;
  const remove = board?.widgets.some((w) => w.id === widget.id) ? placementChange(board, widget, "remove") : null;
  const targets = [...(home.data ? [home.data] : []), ...(list.data?.dashboards ?? [])].filter(
    (b) => b.canEdit && b.id !== widget.dashboardId && b.id !== board?.id,
  );
  const add = async () => {
    const key = await pickOne({
      title: t("mobile.workspace.pin"),
      options: targets.map((b) => ({ key: b.id, label: b.kind === "home" ? t("dashboards.home") : b.title })),
    });
    const target = targets.find((b) => b.id === key);
    const input = target && placementChange(target, widget, "add");
    if (input) save.mutate(input, { onSuccess: () => toast({ title: t("mobile.common.done") }), onError: failed });
  };
  return (
    <GroupedList>
      {widget.canEdit && targets.length > 0 ? (
        <GroupedRow
          icon="plus"
          label={t("mobile.workspace.pin")}
          disabled={save.isPending}
          onPress={() => void add()}
        />
      ) : null}
      {remove ? (
        <GroupedRow
          icon="trash"
          label={t("mobile.workspace.detach")}
          disabled={save.isPending}
          onPress={() => save.mutate(remove, { onSuccess: () => goBack(), onError: failed })}
        />
      ) : null}
    </GroupedList>
  );
}
