import {
  type NoticeCategory,
  type NoticeLevel,
  useNoticePrefs,
  useSetNoticeLevel,
  useSetNoticePref,
} from "@agenteschat/client";
import { NOTICE_LEVELS, noticeGroups } from "@agenteschat/client/lib/notice-prefs";
import { Card, CardHeader, Segmented, SettingRow, SettingRows, Switch } from "@agenteschat/ui";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { OpenThisMacButton } from "@/components/ThisMac";
import { useBrowserNotices } from "@/components/WebPush";
import { desktopHasSettingsLayer, inDesktopApp } from "@/lib/desktop";
import { useToast } from "@/lib/toast";

/** Kinds whose name says it all: no ⓘ beside them. */
const PLAIN: ReadonlySet<NoticeCategory> = new Set(["waiting", "tasks", "reactions", "computers"]);

/**
 * Configurações › Notificações (ADR 0071 §8): where notifications reach me (this browser, and the way to the apps),
 * how much notifies in one choice, then one switch per kind for this workspace, by who it is from. The inbox keeps
 * everything; these choose what becomes a push or a banner.
 */
export function NoticePrefsSection() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const prefs = useNoticePrefs(org.id);
  const set = useSetNoticePref(org.id);
  const setLevel = useSetNoticeLevel(org.id);
  const failed = { onError: () => toast.show(t("noticePrefs.failed"), "error") };
  const browser = useBrowserNotices();
  const phones = prefs.data?.phones ?? 0;
  const navigate = useNavigate();

  return (
    <>
      <Card aria-labelledby="notice-where">
        <CardHeader id="notice-where" title={t("noticePrefs.whereTitle")} />
        <SettingRows>
          {browser.shown && !inDesktopApp() && (
            <SettingRow
              id="notice-browser"
              title={t("noticePrefs.browser")}
              hint={browser.blocked ? undefined : t("shell.browserNoticesHint")}
              status={browser.blocked && t("shell.browserNoticesBlocked")}
            >
              <Switch
                checked={browser.on}
                onCheckedChange={browser.change}
                disabled={browser.blocked || browser.busy}
                aria-label={t("noticePrefs.browser")}
              />
            </SettingRow>
          )}
          <SettingRow
            id="notice-apps"
            title={t("settings.section.download")}
            status={phones > 0 && t("noticePrefs.phoneOn")}
            onOpen={() =>
              void navigate({
                to: "/org/$orgId/settings/$section",
                params: { orgId: org.id, section: "download" },
              })
            }
          />
          {/* In the app its notifications are the app's own choice, made in its settings. The row names this computer
              by its system ("This PC", "This Mac"), as "This browser". */}
          {inDesktopApp() && desktopHasSettingsLayer() && (
            <SettingRow id="notice-mac" title={t("settings.thisDevice.title")} hint={t("noticePrefs.macHelp")}>
              <OpenThisMacButton section="app" focus="notifications">
                {t("settings.thisDevice.section.app")}
              </OpenThisMacButton>
            </SettingRow>
          )}
        </SettingRows>
      </Card>

      <Card aria-labelledby="notice-what">
        <CardHeader id="notice-what" title={t("noticePrefs.whatTitle")} subtitle={t("noticePrefs.mutedNote")} />
        {prefs.data ? (
          prefs.data.level !== undefined && (
            <SettingRows>
              <SettingRow
                fit
                id="notice-level"
                title={t("noticePrefs.level.title")}
                hint={t("noticePrefs.level.help")}
                status={prefs.data.level === null && t("noticePrefs.level.custom")}
              >
                <Segmented<NoticeLevel | "">
                  size="sm"
                  label={t("noticePrefs.level.title")}
                  value={prefs.data.level ?? ""}
                  onValueChange={(level) => level && setLevel.mutate(level, failed)}
                  options={NOTICE_LEVELS.map((l) => ({ value: l, label: t(`noticePrefs.level.${l}`) }))}
                />
              </SettingRow>
            </SettingRows>
          )
        ) : prefs.isError ? (
          <ErrorState message={t("noticePrefs.loadFailed")} onRetry={() => void prefs.refetch()} />
        ) : (
          <LoadingLine width={320} />
        )}
      </Card>

      {prefs.data &&
        noticeGroups(prefs.data.categories).map((g) => (
          <Card key={g.id} aria-labelledby={`notice-group-${g.id}`}>
            <CardHeader id={`notice-group-${g.id}`} title={t(`noticePrefs.group.${g.id}`)} />
            <SettingRows>
              {g.categories.map((c) => (
                <SettingRow
                  key={c.id}
                  id={`notice-${c.id}`}
                  title={t(`noticePrefs.category.${c.id}.title`)}
                  hint={PLAIN.has(c.id) ? undefined : t(`noticePrefs.category.${c.id}.help`)}
                >
                  <Switch
                    checked={c.on}
                    onCheckedChange={(on) => set.mutate({ category: c.id, on }, failed)}
                    aria-label={t(`noticePrefs.category.${c.id}.title`)}
                  />
                </SettingRow>
              ))}
            </SettingRows>
          </Card>
        ))}
    </>
  );
}
