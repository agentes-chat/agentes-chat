import { type AppNotification, useCalendar, useIssues, useNotifications, useWorkingRuns } from "@agenteschat/client";
import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import { GroupedHeader, GroupedList, GroupedRow, LargeTitleScreen } from "@/ui";
import { router } from "@/ui/navigation";
import { HomeWidgets } from "../chats/HomeWidgets";
import { chatHref, notificationHref } from "../links/logic";
import { useDirectory, useNow, useOrgId, usePullRefresh } from "../shared/hooks";
import { useTabHeader } from "../shared/tabHeader";
import { type Destination, destinations, type Section } from "./layout";
import { usePreferences } from "./preferences";

const go = (d: Destination) => router.navigate(destinations[d]);
const pages: Destination[] = ["tasks", "calendar", "drive", "wiki", "dashboards", "store", "settings"];
export function MoreScreen() {
  const { t } = useTranslation();
  return (
    <LargeTitleScreen title={t("mobile.workspace.more")} {...useTabHeader()}>
      <GroupedList>
        {pages.map((k) => (
          <GroupedRow key={k} label={t(`mobile.workspace.${k}`)} chevron onPress={() => go(k)} />
        ))}
      </GroupedList>
      <Customize />
    </LargeTitleScreen>
  );
}
function Customize() {
  const { t } = useTranslation();
  return (
    <GroupedList>
      <GroupedRow label={t("mobile.workspace.customize")} accent chevron onPress={() => router.push("/me/start")} />
    </GroupedList>
  );
}
type Item = { key: string; label: string; sub?: string; open: () => void };
function notice(n: AppNotification, t: string): Item {
  const href = notificationHref(n);
  return {
    key: n.id,
    label: n.latest.title || n.latest.text || t,
    open: () => {
      if (href && !n.waiting) router.push(href);
      else router.navigate(n.waiting ? "/activity?filter=waiting" : "/activity");
    },
  };
}
export function HomeScreen() {
  const { t } = useTranslation();
  const id = useOrgId();
  const { sections, hidden } = usePreferences();
  const dir = useDirectory();
  const [collapsed, setCollapsed] = useState(false);
  const runs = useWorkingRuns(id);
  const tasks = useIssues(id, "", "", { mine: true });
  const now = useNow(60000);
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const events = useCalendar(id, today.toISOString(), new Date(today.valueOf() + 7 * 86400000).toISOString());
  const waiting = useNotifications(id, "waiting");
  const recent = useNotifications(id, "all");
  const pull = usePullRefresh(() =>
    Promise.all([runs.refetch(), tasks.refetch(), events.refetch(), waiting.refetch(), recent.refetch()]),
  );
  const inbox = t("mobile.workspace.activity");
  const lists: Record<Exclude<Section, "ask" | "widgets">, { target: Destination; items: Item[] }> = {
    attention: {
      target: "activity",
      items: (waiting.data?.pages[0]?.items ?? []).filter((n) => n.waiting && !n.doneAt).map((n) => notice(n, inbox)),
    },
    recent: {
      target: "activity",
      items: (recent.data?.pages[0]?.items ?? []).filter((n) => !n.waiting).map((n) => notice(n, inbox)),
    },
    tasks: {
      target: "tasks",
      items: (tasks.data ?? [])
        .filter((i) => i.status !== "done" && i.status !== "canceled")
        .map((i) => ({ key: i.id, label: i.title, open: () => router.push(`/issues/${i.number}`) })),
    },
    working: {
      target: "agents",
      items: (runs.data ?? [])
        .filter((r) => r.status === "running")
        .map((r) => ({
          key: r.runId,
          label: dir.nameOf({ type: "agent", id: r.agentId }),
          open: () => (r.channelId ? router.push(chatHref(r.channelId, r.threadId)) : go("agents")),
        })),
    },
    upcoming: {
      target: "calendar",
      items: (events.data?.events ?? [])
        .filter((e) => Date.parse(e.end) > now)
        .sort((a, b) => a.start.localeCompare(b.start))
        .map((e) => ({
          key: e.id + e.start,
          label: e.title,
          sub: new Date(e.start).toLocaleString(),
          open: () => go("calendar"),
        })),
    },
  };
  return (
    <LargeTitleScreen title={t("mobile.workspace.home")} {...useTabHeader()} pull={pull}>
      {sections
        .filter((s) => !hidden.includes(s))
        .map((s) => {
          const title = t(`mobile.workspace.${s}`);
          if (s === "ask")
            return (
              <GroupedList key={s}>
                <GroupedRow icon="agent" label={title} chevron onPress={() => go("agents")} />
              </GroupedList>
            );
          if (s === "widgets")
            return <HomeWidgets key={s} limit={3} collapsed={collapsed} onToggle={() => setCollapsed(!collapsed)} />;
          const { target, items } = lists[s];
          if (!items.length) return null;
          return (
            <Fragment key={s}>
              <GroupedHeader>{title}</GroupedHeader>
              <GroupedList>
                {items.slice(0, 3).map((i) => (
                  <GroupedRow key={i.key} label={i.label} {...(i.sub ? { sub: i.sub } : {})} chevron onPress={i.open} />
                ))}
                <GroupedRow
                  label={t("home.seeAll")}
                  accent
                  onPress={() => (s === "attention" ? router.navigate("/activity?filter=waiting") : go(target))}
                />
              </GroupedList>
            </Fragment>
          );
        })}
      <Customize />
    </LargeTitleScreen>
  );
}
