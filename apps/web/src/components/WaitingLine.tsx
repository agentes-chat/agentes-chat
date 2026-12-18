import type { WaitingItem } from "@agenteschat/client";
import { useWaitOrigin, useWaitSelection } from "@agenteschat/client/lib/conversation-waits";
import { type ConversationWait, waitingBarOf, waitingOpen } from "@agenteschat/client/lib/waiting";
import { Button, Icon } from "@agenteschat/ui";
import { Trans, useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useNotificationHref } from "@/components/NotificationOpen";
import { useOrg } from "@/components/org-context";
import { WaitMark } from "@/components/RequestCard";
import { useDirectory } from "@/hooks/useDirectory";
import { TYPED_VALUES } from "@/i18n";

/** The composer points back to the selected request. In a thread, the card itself takes over (ADR 0172). */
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
  const line = (
    <>
      {agent && (
        <span className="ac-typing__avatars" aria-hidden="true">
          <span className="ac-typing__tok">
            <AgentAvatar agentId={agent.id} size="xs" name={name} state={item.neutral ? "idle" : "waiting"} />
          </span>
        </span>
      )}
      {item.neutral ? <Icon name="clock" size={14} tone="faint" /> : <WaitMark />}
      <span className="wait-line__words">
        <span className="ac-typing__text">
          <span className="wait-line__status">
            {item.neutral ? (
              t("receipts.waiting", { names: name, count: 1 })
            ) : bar ? (
              <>
                <Trans
                  i18nKey={`ask.bar.${bar.kind}` as const}
                  values={{ name }}
                  components={{ b: <b /> }}
                  {...TYPED_VALUES}
                />
                {bar.what && (
                  <span className="wait-line__summary">
                    <span className="ac-typing__about-dot"> · </span>
                    {bar.what}
                  </span>
                )}
              </>
            ) : (
              <b>{t("ask.bar.here", { count: items.length })}</b>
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
    <>
      {item.fromThread || item.fromChannel !== undefined ? (
        <a
          className="wait-line"
          href={href(waitingOpen(item), org.id)}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            onSee(item);
          }}
        >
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
      {next && (
        <Button variant="ghost" size="sm" aria-label={t("ask.dock.next")} title={t("ask.dock.next")} onClick={next}>
          <span className="ac-typing__more">{t("ask.bar.more", { count: items.length - 1 })}</span>
          <Icon name="chevronRight" size={14} />
        </Button>
      )}
    </>
  );
}
