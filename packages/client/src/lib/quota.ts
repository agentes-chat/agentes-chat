import type { TFunction } from "i18next";
import type { QuotaMeter, QuotaSource } from "../api/types";
import { clockAt, numberFormat } from "./format";

/** Within this many seconds of its end, a window says how many are left ("Resets in 23 seconds") instead of a time. */
const SECONDS_SHOWN = 120;

/**
 * One limit's words (ADR 0281 and 0251 addenda of 2026-12-14), for the web's and the phone's "Usage limits": its
 * name, "37 of 120", and when it resets ("Resets in 23 seconds", "Resets at 14:02") or that nothing is open.
 */
export function quotaMeterText(t: TFunction, locale: string, m: QuotaMeter, now = Date.now()) {
  const n = numberFormat(locale);
  return {
    name: t(`quota.meter.${m.what}.${m.window}`),
    amount: t("quota.amount", { used: n.format(m.used), limit: n.format(m.limit) }),
    resets: quotaResetText(t, locale, m.resetsAt, now),
  };
}

/** When a window ends: in seconds close to it, its clock time otherwise; null `resetsAt` is a window not open. */
export function quotaResetText(t: TFunction, locale: string, resetsAt: string | null, now = Date.now()) {
  if (!resetsAt) return t("quota.idle");
  const seconds = Math.max(1, Math.ceil((Date.parse(resetsAt) - now) / 1000));
  if (seconds <= SECONDS_SHOWN) return t("quota.resetsIn", { count: seconds });
  return t("quota.resetsAt", { time: clockAt(locale, resetsAt, new Date(now)) });
}

/** A source's heading: the agent itself, a connection made as it by name; none for an app (it has one source). */
export function quotaSourceTitle(t: TFunction, s: QuotaSource): string | null {
  if (s.kind === "agent") return t("quota.agentSource");
  if (s.kind === "connection") return t("quota.connectionSource", { name: s.name ?? "" });
  return null;
}

/** Whether any of the limits is spent: the caller is refused until that window resets. */
export const quotaLimited = (sources: readonly QuotaSource[]) => sources.some((s) => s.meters.some((m) => m.limited));
