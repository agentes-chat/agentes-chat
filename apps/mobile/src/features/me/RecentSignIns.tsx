import { useMe, useSignIns, useSignOutOthers } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { signInPlace, signInProgram, signInWhen } from "@agenteschat/client/lib/sign-ins";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, GroupedFooter, GroupedList, GroupedRow, SkeletonList, useToast } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { openWebPath } from "../links/open-web";
import { LoadFailed } from "../shared/FirstUse";
import { Page } from "./parts";

/**
 * My last sign-ins, pushed from Conta (ADR 0353): each with its browser or app, how and from where, and under them the
 * two ways out for one that wasn't mine. A new password is set on the web, as adding one is.
 */
export function RecentSignInsPage() {
  const { t, i18n } = useTranslation();
  const { orgId } = useOrg();
  const toast = useToast();
  const list = useSignIns();
  const others = useSignOutOthers();
  const hasPassword = useMe().data?.user.hasPassword !== false;
  const refused = list.data?.refused ?? 0;
  return (
    <Page
      title={t("signIns.recent.title")}
      onRefresh={() => list.refetch()}
      footer={
        <Button
          variant="primary"
          wide
          label={t("signIns.recent.signOutOthers")}
          loading={others.isPending}
          onPress={() =>
            others.mutate(undefined, {
              onSuccess: () => toast({ title: t("signIns.recent.signedOutOthers") }),
              onError: (error) => toast({ title: errorText(t, error), icon: "x" }),
            })
          }
        />
      }
    >
      <View style={{ paddingTop: SPACE[4] }}>
        {list.isError && !list.data ? (
          <LoadFailed onRetry={() => void list.refetch()} />
        ) : !list.data ? (
          <SkeletonList rows={3} />
        ) : (
          <GroupedList>
            {(list.data.recent ?? []).map((s) => (
              <GroupedRow
                key={`${s.at} ${s.client} ${s.program} ${s.address}`}
                label={signInProgram(t, s)}
                value={s.current ? t("signIns.recent.here") : undefined}
                sub={signInWhen(t, i18n.language, s)}
                subLines={0}
                belowText={signInPlace(i18n.language, s) || undefined}
              />
            ))}
          </GroupedList>
        )}
        {refused > 0 ? <GroupedFooter>{t("signIns.recent.refused", { count: refused })}</GroupedFooter> : null}
        <GroupedFooter>{t("signIns.recent.notYou")}</GroupedFooter>
        <View style={{ paddingTop: SPACE[6] }}>
          <GroupedList>
            <GroupedRow
              icon="lock"
              label={t(hasPassword ? "shell.newPassword" : "shell.addPassword")}
              chevron
              onPress={() => openWebPath(`/org/${orgId}?account=password`)}
            />
          </GroupedList>
        </View>
      </View>
    </Page>
  );
}
