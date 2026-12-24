import {
  type AccessLevel,
  type BoardShare,
  boardAudienceOf,
  boardShareOf,
  type Dashboard,
  roleShareLevel,
  useDashboard,
  useRoles,
  useShareDashboard,
  withRoleShare,
} from "@agenteschat/client";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useOrg } from "@/providers/org";
import { Locked, RoleMark, Text, useTheme, useToast } from "@/ui";
import { useFailed } from "../routines/hooks";
import { useUnsavedGuard } from "../settings/parts";
import { AccessList, type AccessListRow } from "../shared/AccessList";
import { Face } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useMeId, useOrgId } from "../shared/hooks";
import { goBack, PushedHeader, successHaptic } from "../shared/parts";
import { useCustomRoles } from "./hooks";
import { roleNamesOf } from "./logic";
import { MissingScreen } from "./parts";

/**
 * Share a dashboard, pushed (ADR 0135), as a file's: its owner, who always edits, the whole workspace and the roles,
 * each a level a tap walks through. "Save" in the bar; leaving with a change not saved asks first.
 */
export function ShareScreen({ id }: { id: string }) {
  const { t } = useTranslation();
  const q = useDashboard(useOrgId(), id);
  if (!q.data)
    return (
      <MissingScreen
        title={t("dashboards.share.action")}
        state={q.isLoading ? "loading" : q.isError ? "failed" : "gone"}
        onRetry={() => void q.refetch()}
        gone={t("dashboards.errors.notFound")}
      />
    );
  return <Form key={q.data.id} board={q.data} />;
}

function Form({ board }: { board: Dashboard }) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const insets = useSafeAreaInsets();
  const orgId = useOrgId();
  const { org } = useOrg();
  const meId = useMeId();
  const toast = useToast();
  const failed = useFailed();
  const roles = useCustomRoles();
  const rolesQ = useRoles(orgId);
  const rolesLoaded = rolesQ.isSuccess;
  const share = useShareDashboard(orgId);
  const [draft, setDraft] = useState<BoardShare>(() => boardShareOf(board));
  const [touched, setTouched] = useState(false);
  const change = (next: BoardShare) => {
    setTouched(true);
    setDraft(next);
  };
  // Who sees or edits it changed and not saved: a back swipe asks first.
  const leave = useUnsavedGuard(touched);
  const ready = !share.isPending && board.kind === "board";
  const save = () => {
    if (!ready) return;
    if (!touched) {
      goBack();
      return;
    }
    share.mutate(
      { dashboardId: board.id, ...boardAudienceOf(draft, rolesLoaded ? roles.map((r) => r.id) : undefined) },
      {
        onSuccess: ({ title, audience, roleIds }) => {
          successHaptic();
          toast({
            title:
              audience === "workspace"
                ? t("dashboards.share.nowWorkspace", { title })
                : audience === "private"
                  ? t("dashboards.share.nowPrivate", { title })
                  : t("dashboards.share.nowRoles", { title, roles: roleNamesOf(roleIds, roles).join(", ") }),
          });
          leave();
          goBack();
        },
        onError: failed,
      },
    );
  };
  const levelName = (level: AccessLevel) => t(`share.level.${level}`);
  const owner = board.owner;
  const baseRows: AccessListRow<AccessLevel>[] = [
    ...(owner
      ? [
          {
            key: "owner",
            icon: "person" as const,
            leading: <Face who={{ type: owner.kind, id: owner.id }} size={26} live={false} />,
            label: owner.kind === "person" && owner.id === meId ? t("share.you", { name: owner.name }) : owner.name,
            level: "edit" as const,
            levels: ["edit" as const],
            onChange: () => {},
          },
        ]
      : []),
    {
      key: "workspace",
      icon: "globe",
      label: t(modeKey(org, "share.everyone")),
      level: draft.everyone,
      levels: ["none", "view", "edit"],
      onChange: (everyone) => change({ ...draft, everyone }),
    },
  ];
  const roleRows = roles.map((r): AccessListRow<AccessLevel> => {
    const level = roleShareLevel(draft, r.id);
    return {
      key: r.id,
      icon: "members",
      leading: <RoleMark color={r.color} icon={r.icon} size={24} />,
      label: r.name,
      hint: t("dashboards.audience.people", { count: r.people }),
      level: level ?? (draft.everyone === "view" ? "view" : "none"),
      levels: draft.everyone === "view" ? ["view", "edit"] : ["none", "view", "edit"],
      ...(draft.everyone === "edit" ? { action: t("share.addRow") } : {}),
      onChange: (next) =>
        change(withRoleShare(draft, r.id, draft.everyone === "view" && next === "view" ? "none" : next)),
    };
  });
  return (
    <View style={[styles.screen, { backgroundColor: c.grouped }]}>
      <PushedHeader
        title={t("dashboards.share.action")}
        subtitle={board.title}
        solid={false}
        grouped
        action={{ label: t("dashboards.share.save"), disabled: !ready, onPress: save }}
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ gap: 16, paddingTop: 16, paddingBottom: 24 + insets.bottom }}
      >
        {board.kind === "home" ? (
          <Text variant="footnote" tone="muted" style={styles.note}>
            {t("dashboards.errors.homeFixed")}
          </Text>
        ) : (
          <Locked when={share.isPending} style={styles.lists}>
            <Text variant="footnote" tone="muted" style={styles.note}>
              {t("widgets.exposure")}
            </Text>
            <AccessList levelName={levelName} rows={baseRows} />
            <AccessList title={t("share.groupRoles")} levelName={levelName} rows={roleRows} />
            {rolesQ.isError && !rolesQ.data ? (
              <LoadFailed error={rolesQ.error} onRetry={() => void rolesQ.refetch()} />
            ) : null}
          </Locked>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  lists: { gap: 16 },
  note: { paddingHorizontal: 32 },
});
