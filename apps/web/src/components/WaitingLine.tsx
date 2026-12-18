import type { WaitingItem } from "@agenteschat/client";
import { approvalTitle } from "@agenteschat/client/lib/approval-words";
import { useWaitOrigin, useWaitSelection } from "@agenteschat/client/lib/conversation-waits";
import { type ConversationWait, waitingBarOf, waitingOpen } from "@agenteschat/client/lib/waiting";
import { Button, Icon } from "@agenteschat/ui";
import { Trans, useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { DetailsLink } from "@/components/details-link";
import { useNotificationHref } from "@/components/NotificationOpen";
import { useOrg } from "@/components/org-context";
import { WaitMark } from "@/components/RequestCard";
import { useDirectory } from "@/hooks/useDirectory";
import { TYPED_VALUES } from "@/i18n";
import { inPlaceClick } from "@/lib/navigate";

/** Review a thread approval in place, or follow the separate link to its message (ADR 0172). */
export function WaitingLine({
  items,
  onSee,
}: {
  items: readonly ConversationWait[];
  onSee: (item: WaitingItem) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const { current: item, next } = useWaitSelection(items);
  const origin = useWaitOrigin(org.id, item, t("threads.dm"));
  const href = useNotificationHref();
  if (!item) return null;
  const bar = waitingBarOf(item);
  const agent = bar ? dir.anyAgent(bar.agentId) : undefined;
  const name = agent?.name ?? t("channel.unknownAgent");
  const avatar = agent && (
    <span aria-hidden="true">
      <AgentAvatar agentId={agent.id} size="xs" name={name} state={item.neutral ? "idle" : "waiting"} />
    </span>
  );
  const request = item.neutral ? (
    t("receipts.waiting", { names: name, count: 1 })
  ) : bar ? (
    <Trans i18nKey={`ask.bar.${bar.kind}` as const} values={{ name }} components={{ b: <b /> }} {...TYPED_VALUES} />
  ) : (
    <b>{t("ask.bar.here", { count: items.length })}</b>
  );
  const more = next && (
    <Button variant="ghost" size="sm" aria-label={t("ask.dock.next")} title={t("ask.dock.next")} onClick={next}>
      <span className="ac-typing__more">{t("ask.bar.more", { count: items.length - 1 })}</span>
      <Icon name="chevronRight" size={14} />
    </Button>
  );
  const target = href(waitingOpen(item), org.id);
  const open = (event: React.MouseEvent) => inPlaceClick(event, () => onSee(item));
  if (item.review) {
    const action = approvalTitle(t, item.review);
    return (
      <div className="wait-review" aria-live="polite" data-personal={!item.neutral || undefined}>
        <DetailsLink
          className="wait-review__open"
          item={{ kind: "approval", id: item.review.id }}
          aria-haspopup="dialog"
        >
          <span className="wait-review__head">
            {avatar}
            <span className="wait-review__who">{request}</span>
            <span className="wait-review__action">
              {t("home.action.review")}
              <Icon name="chevronRight" size={14} />
            </span>
          </span>
          <strong className="wait-review__title" title={action}>
            {action}
          </strong>
        </DetailsLink>
        <div className="wait-review__foot">
          <a
            className="wait-review__thread"
            href={target}
            onClick={open}
            aria-label={[t("threads.open"), origin].filter(Boolean).join(" · ")}
          >
            <Icon name="thread" size={14} />
            <span title={origin}>{origin || t("threads.open")}</span>
          </a>
          {more}
        </div>
      </div>
    );
  }
  const line = (
    <>
      {avatar && (
        <span className="ac-typing__avatars" aria-hidden="true">
          <span className="ac-typing__tok">{avatar}</span>
        </span>
      )}
      <WaitMark />
      <span className="wait-line__words">
        <span className="ac-typing__text">
          <span className="wait-line__status">
            {request}
            {bar?.what && (
              <span className="wait-line__summary">
                <span className="ac-typing__about-dot"> · </span>
                {bar.what}
              </span>
            )}
          </span>
        </span>
        {origin && (
          <span className="wait-line__place">
            {item.fromThread && <Icon name="thread" size={14} />}
            <span className="ac-typing__text wait-line__origin" title={origin}>
              {origin}
            </span>
          </span>
        )}
      </span>
    </>
  );
  return (
    <div className="ac-typing" aria-live="polite" data-active="true" data-ask="true">
      {item.fromThread || item.fromChannel !== undefined ? (
        <a className="wait-line" href={target} onClick={open}>
          {line}
          <span className="wait-line__action">
            <span className="ac-typing__sep" aria-hidden="true" />
            <span className="ac-typing__see">{item.fromThread ? t("threads.open") : t("ask.bar.see")}</span>
          </span>
        </a>
      ) : (
        <>
          {line}
          <span className="ac-typing__sep" aria-hidden="true" />
          <Button variant="bare" className="ac-typing__see" onClick={() => onSee(item)}>
            {t("ask.bar.see")}
          </Button>
        </>
      )}
      {more}
    </div>
  );
}
