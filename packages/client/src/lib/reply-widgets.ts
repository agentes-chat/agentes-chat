/**
 * The widgets an agent made in a conversation (ADR 0310 §6), as its reply carries them (`meta.widgets`): ids only,
 * read again by the apps (`useWidget`), so a widget shows only to whoever sees its board, as it is now.
 */

export interface ReplyWidgetRef {
  id: string;
  dashboardId: string;
}

/** The most a reply draws (the engine's `REPLY_WIDGETS_MAX`). */
const MAX = 4;

export function replyWidgetsOf(meta: Record<string, unknown> | null | undefined): ReplyWidgetRef[] {
  const list = Array.isArray(meta?.widgets) ? (meta.widgets as unknown[]) : [];
  const out: ReplyWidgetRef[] = [];
  for (const w of list) {
    const ref = w as Partial<ReplyWidgetRef> | null;
    if (typeof ref?.id !== "string" || typeof ref.dashboardId !== "string") continue;
    if (out.some((o) => o.id === ref.id)) continue;
    out.push({ id: ref.id, dashboardId: ref.dashboardId });
  }
  return out.slice(0, MAX);
}
