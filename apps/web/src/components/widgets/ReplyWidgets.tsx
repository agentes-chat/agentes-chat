import type { Widget } from "@agenteschat/client";
import { useWidget } from "@agenteschat/client";
import { replyWidgetsOf } from "@agenteschat/client/lib/reply-widgets";
import { Skeleton, SkeletonGroup, WidgetCard } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useNow } from "@/hooks/useNow";
import { useBoardLabels, useWidgetCardParts, widgetTitle } from "./parts";
import { WidgetPanel } from "./WidgetPanel";

/** A reply's widget is two of a board's rows high (`.wg--reply`), its placeholder too, so nothing moves as it loads. */
const REPLY_HEIGHT = 252;

/**
 * The widgets an agent made in its reply (ADR 0310 §6), each as it is now and in its look, for whoever sees its board:
 * one this person can't see (another's board, a widget since removed) isn't drawn. A press on one opens its panel in
 * place, as on a board, where it is pressed, changed or updated.
 */
export function ReplyWidgets({ meta }: { meta: Record<string, unknown> | null | undefined }) {
  const { org } = useOrg();
  const [open, setOpen] = useState<string | null>(null);
  const refs = replyWidgetsOf(meta);
  if (refs.length === 0) return null;
  return (
    <div className="reply-widgets">
      {refs.map((r) => (
        <ReplyWidget key={r.id} widgetId={r.id} onOpen={() => setOpen(r.id)} />
      ))}
      <WidgetPanel orgId={org.id} widgetId={open} onClose={() => setOpen(null)} />
    </div>
  );
}

function ReplyWidget({ widgetId, onOpen }: { widgetId: string; onOpen: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const widget = useWidget(org.id, widgetId);
  if (widget.isPending)
    return (
      <SkeletonGroup label={t("common.loading")} className="reply-widgets__wait">
        <Skeleton shape="block" width="100%" height={REPLY_HEIGHT} />
      </SkeletonGroup>
    );
  return widget.data ? <ReplyWidgetCard widget={widget.data} onOpen={onOpen} /> : null;
}

function ReplyWidgetCard({ widget, onOpen }: { widget: Widget; onOpen: () => void }) {
  const { t, i18n } = useTranslation();
  const now = useNow(60_000);
  const board = useBoardLabels();
  const { name: _name, color, status, ...parts } = useWidgetCardParts(widget, { now });
  return (
    <WidgetCard
      className="wg--reply"
      data-widget={widget.id}
      title={widgetTitle(t, widget)}
      spec={widget.spec}
      status={status}
      color={color}
      size={{ w: widget.layout.w, h: 2 }}
      locale={i18n.language}
      {...parts}
      board={board}
      onOpen={onOpen}
    />
  );
}
