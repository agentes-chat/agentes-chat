import { type Machine, useComputerUsage, useMachines } from "@agenteschat/client";
import { Meter, onSight, sight } from "@agenteschat/ui";
import { memo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useThisMac } from "./ThisMac";
import "./sidebar-usage.css";

const GB = 2 ** 30;
/** In front of someone: another window in front, or nobody at the computer, asks nothing of it. */
const looking = () => sight() === "present";

/**
 * The computer whose use the sidebar shows: the one the desktop app runs on, else the only one online the person may
 * read. With several and none of them here, none: the sidebar never picks one for them.
 */
export function usageComputer(machines: readonly Machine[], hereId: string | undefined): Machine | null {
  const readable = machines.filter((m) => m.online && m.saysUsage);
  return readable.find((m) => m.id === hereId) ?? (readable.length === 1 ? (readable[0] ?? null) : null);
}

/**
 * The sidebar's foot (ADR 0329): how much of the agents' computer is in use now, its processors and its memory. Apart
 * from the sidebar so a new reading draws these two lines alone; its bars don't move between readings, since every
 * frame is a repaint on the CPU in the Linux app.
 */
export const SidebarUsage = memo(function SidebarUsage({ orgId }: { orgId: string }) {
  const { t, i18n } = useTranslation();
  const machines = useMachines(orgId);
  const here = useThisMac(orgId).data?.machineId;
  const machine = usageComputer(machines.data ?? [], here ?? undefined);
  const seen = useSyncExternalStore(onSight, looking);
  const usage = useComputerUsage(orgId, machine?.id ?? null, seen).data;
  if (!machine || !usage) return null;
  const percent = new Intl.NumberFormat(i18n.language, { style: "percent", maximumFractionDigits: 0 });
  const gb = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 });
  const rows = [
    { id: "cpu", label: t("sidebarUsage.cpu"), share: usage.cpu },
    {
      id: "memory",
      label: t("sidebarUsage.memory"),
      share: usage.memory,
      title: t("sidebarUsage.memoryOf", {
        used: gb.format((usage.memory * usage.memoryBytes) / GB),
        total: gb.format(usage.memoryBytes / GB),
      }),
    },
  ];
  return (
    <section className="sidebar-usage" aria-label={t("sidebarUsage.region", { name: machine.name })}>
      {rows.map((r) => (
        <div key={r.id} className="sidebar-usage__row" title={r.title}>
          <span>{r.label}</span>
          <Meter value={Math.round(r.share * 100)} max={100} label={r.label} size="sm" />
          <span className="sidebar-usage__value">{percent.format(r.share)}</span>
        </div>
      ))}
    </section>
  );
});
