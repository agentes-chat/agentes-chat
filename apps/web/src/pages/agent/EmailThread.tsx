import {
  type Agent,
  type AgentEmailItem,
  type AgentEmailThread,
  type AgentEmailWriters,
  useAgentEmailActions,
  useAgentEmailThread,
} from "@agenteschat/client";
import { emailWho, heldLine, sentLine, unansweredReason } from "@agenteschat/client/lib/agent-email";
import { clockAt, formatShortDate, formatTime } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { isEmail, sentText, sentLine as sentWords, visibleText } from "@agenteschat/client/lib/text";
import { Avatar, Button, Card, CardHeader, Chip, Icon, type IconName } from "@agenteschat/ui";
import { type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { AskAgentButton } from "@/components/AskAgentButton";
import { DetailsLink } from "@/components/details-link";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useEscClose } from "@/hooks/useEscClose";
import { softBreaks } from "@/lib/soft-breaks";
import { useToast } from "@/lib/toast";
import { useAgentEdit } from "./context";
import type { EmailFolder } from "./EmailTab";

/** A longer conversation opens on its last emails, the older ones behind one line. */
const SHOWN = 3;

/** What waits for the person's decision, in one line that opens that very request over the page. */
export const AsksLine = ({ approvalId, children }: { approvalId: string; children: ReactNode }) => (
  <DetailsLink item={{ kind: "approval", id: approvalId }} className="agp-mail__asks ac-iconline">
    <Icon name="waiting" size={16} className="agp-mail__waits" />
    <span>{children}</span>
    <Icon name="chevronRight" size={16} className="agp-mail__go" />
  </DetailsLink>
);

/**
 * One conversation, the oldest email first. Opened, it is read. Every name, subject and text in it was typed by a
 * stranger: shown as text, its links as they are written, no picture loaded, and with the characters that turn its
 * direction written out (`sentText`), or a file's name could pass for another. An address has every unseen character
 * written out (`visibleText`): it is what tells who really wrote. `row`: its line in the list, shown until the
 * conversation comes.
 */
export function EmailThread({
  id,
  row,
  writers,
  folder,
  onBack,
}: {
  id: string;
  row: AgentEmailThread | undefined;
  writers: AgentEmailWriters | undefined;
  /** Where it was opened from, and goes back to. */
  folder: EmailFolder;
  onBack: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  const g = agentGrammar(agent.name);
  const thread = useAgentEmailThread(org.id, agent.id, id);
  const { markRead, markUnread } = useAgentEmailActions(org.id, agent.id);
  const [whole, setWhole] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  const emails = useRef<HTMLOListElement>(null);
  useEffect(() => back.current?.focus(), []);
  useEffect(() => {
    if (whole) emails.current?.focus({ preventScroll: true });
  }, [whole]);
  useEscClose(onBack);
  // Also what arrives while it is open.
  const unread = thread.data?.unread;
  const read = useEffectEvent(() => markRead.mutate(id));
  useEffect(() => {
    if (unread) read();
  }, [unread]);

  const now = thread.data ?? row;
  const subject = sentWords(now?.subject ?? "") || t("approval.email.noSubject");
  const items = thread.data?.items ?? [];
  const older = whole || items.length <= SHOWN + 1 ? 0 : items.length - SHOWN;
  const cameIn = items.findLast((item) => item.direction === "in");
  // The agent never reads one held back.
  const last = items.findLast((item) => item.state !== "held");
  // What became of its answer is the conversation's to say: the email that waited for it carries no reason of its own.
  const why = now && unansweredReason(t, now.reason, { agent: agent.name, org: org.name, writers });
  const unanswered =
    thread.data?.state === "not_answered" && !cameIn?.reason
      ? thread.data.reason === "run_failed"
        ? t("agentEmail.runFailed", g)
        : why && t("agentEmail.unanswered", { reason: why })
      : null;
  const other = last && (last.direction === "in" ? last.fromAddress : last.to[0]);
  return (
    <Card as="section" className="agp-card" aria-labelledby="agent-mail-subject">
      <div className="agp-mail__bar">
        <Button ref={back} size="sm" variant="ghost" icon="chevronLeft" onClick={onBack}>
          {t(`agentEmail.folder.${folder}`)}
        </Button>
        {cameIn && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              // First back to the list: open, it would be read again at once.
              onBack();
              markUnread.mutate(id);
            }}
          >
            {t("contextMenu.markUnread")}
          </Button>
        )}
      </div>
      {thread.isError && !thread.data ? (
        <ErrorState error={thread.error} onRetry={() => void thread.refetch()} />
      ) : (
        <>
          <CardHeader
            id="agent-mail-subject"
            title={<span className="agp-mail__subject">{now ? subject : t("common.loading")}</span>}
          />
          {now?.state === "waiting" &&
            (thread.data?.mine && thread.data.approvalId ? (
              <AsksLine approvalId={thread.data.approvalId}>{t("agentEmail.waits", g)}</AsksLine>
            ) : (
              <FactLine icon="waiting">{t(now.mine ? "agentEmail.waits" : "agentEmail.waitsOther", g)}</FactLine>
            ))}
          {thread.isLoading ? (
            <LoadingList count={2} />
          ) : (
            <ol className="agp-list agp-mail__thread" ref={emails} tabIndex={-1}>
              {older > 0 ? (
                <li className="agp-mail__bar">
                  <Button size="sm" variant="ghost" icon="chevronDown" onClick={() => setWhole(true)}>
                    {t("agentEmail.showEarlier", { count: older })}
                  </Button>
                </li>
              ) : (
                thread.data?.more && <li className="agp-mail__fact">{t("agentEmail.earlier")}</li>
              )}
              {items.map((item, i) =>
                i < older ? null : (
                  <EmailItem
                    key={item.id}
                    threadId={id}
                    item={item}
                    // Every read moves it, also one that finds the same: what is said of an email's age moves with it.
                    readAt={thread.dataUpdatedAt}
                    agent={agent}
                    writers={writers}
                    answers={thread.data?.more || items.slice(0, i).some((before) => before.direction === "in")}
                    onReleased={() => back.current?.focus()}
                  />
                ),
              )}
            </ol>
          )}
          {unanswered && (
            <FactLine icon={thread.data?.reason === "not_needed" ? "info" : "alert"}>{unanswered}</FactLine>
          )}
          {last && (
            <span className="agp-mail__ask">
              <AskAgentButton
                size="sm"
                agent={agent}
                label={t("agentEmail.ask", g)}
                // None of the stranger's words: what is in the draft goes to the agent as the person's own.
                draft={
                  other && isEmail(other)
                    ? t("agentEmail.askDraft", {
                        address: visibleText(other),
                        date: formatShortDate(i18n.language, last.at),
                      })
                    : undefined
                }
              />
            </span>
          )}
        </>
      )}
    </Card>
  );
}

const FactLine = ({ icon, children }: { icon: IconName; children: ReactNode }) => (
  <p className="agp-mail__fact ac-iconline">
    <Icon name={icon} size={14} />
    <span>{children}</span>
  </p>
);

/**
 * One email: who and when, its text, and in one small line what became of it. The addresses are behind the name.
 * `answers`: something came in before it, so one the agent sent answers it.
 */
function EmailItem({
  threadId,
  item,
  readAt,
  agent,
  writers,
  answers,
  onReleased,
}: {
  threadId: string;
  item: AgentEmailItem;
  readAt: number;
  agent: Agent;
  writers: AgentEmailWriters | undefined;
  answers: boolean;
  onReleased: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const [open, setOpen] = useState(false);
  const factsId = useId();
  const ours = item.direction === "out";
  const held = item.state === "held";
  const who = ours ? agent.name : emailWho(item.fromName, item.fromAddress);
  const sent = ours ? sentLine(t, item, readAt) : null;
  const unanswered =
    !ours && !held ? unansweredReason(t, item.reason, { agent: agent.name, org: org.name, writers }) : null;
  const approver = item.sentBy && item.sentBy !== "itself" ? item.sentBy.userId : null;
  const left = item.state !== "sending" && item.state !== "failed";
  const approverName = approver && dir.memberById.get(approver)?.name;
  const letOut =
    ours && item.sentBy && (approver || left)
      ? approver
        ? approverName
          ? t("agentEmail.approvedBy", { person: approverName })
          : t("agentEmail.approvedByGone")
        : t(answers ? "agentEmail.answeredItself" : "agentEmail.sentItself")
      : null;
  const became = [letOut, sent].filter(Boolean).join(" · ");
  const becameIcon = sent
    ? item.state === "sending" || item.state === "sent"
      ? "clock"
      : "alert"
    : approver
      ? "approve"
      : "reply";
  const facts: [string, string][] = [
    [t("approval.email.from"), visibleText(item.fromAddress)],
    [t("approval.email.to"), item.to.map(visibleText).join(", ")],
    [t("approval.email.cc"), item.cc.map(visibleText).join(", ")],
    [t("agentEmail.date"), `${formatShortDate(i18n.language, item.at, true)} ${formatTime(i18n.language, item.at)}`],
  ];
  return (
    <li className="ac-mediarow ac-mediarow--row ac-mediarow--dense">
      <span className="ac-mediarow__face">
        {ours ? (
          <AgentAvatar agentId={agent.id} name={agent.name} size="sm" />
        ) : (
          <Avatar kind="person" name={who} size="sm" />
        )}
      </span>
      <span className="ac-mediarow__head">
        <Button
          variant="bare"
          className="agp-mail__who"
          aria-expanded={open}
          aria-controls={factsId}
          onClick={() => setOpen(!open)}
        >
          <b>{softBreaks(who, "@.")}</b>
          <Icon name="chevronDown" size={14} inline className="agp-mail__more" />
        </Button>
      </span>
      <time className="ac-mediarow__end agp-mail__when" dateTime={item.at}>
        {clockAt(i18n.language, item.at)}
      </time>
      <div className="ac-mediarow__body">
        <dl id={factsId} className="agp-mail__facts" hidden={!open}>
          {facts.map(
            ([label, value]) =>
              value && (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{softBreaks(value, "@.")}</dd>
                </div>
              ),
          )}
        </dl>
        {held ? (
          <HeldEmail threadId={threadId} item={item} agent={agent} onReleased={onReleased} />
        ) : (
          item.text && <p className="agp-mail__text">{sentText(item.text)}</p>
        )}
        {item.attachments.length > 0 && (
          <span className="agp-mail__files">
            {item.attachments.map((file, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two files of one email may have one name
              <Chip key={i} icon="file">
                {sentWords(file.name) || t("live.conversation.untitled")}
              </Chip>
            ))}
          </span>
        )}
        {became && <FactLine icon={becameIcon}>{became}</FactLine>}
        {unanswered && <FactLine icon="info">{t("agentEmail.unanswered", { reason: unanswered })}</FactLine>}
      </div>
    </li>
  );
}

/** An email in Spam: why, the way out of it, and its text only when the person asks. */
function HeldEmail({
  threadId,
  item,
  agent,
  onReleased,
}: {
  threadId: string;
  item: AgentEmailItem;
  agent: Agent;
  onReleased: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const { release, heldText } = useAgentEmailActions(org.id, agent.id);
  const text = useRef<HTMLParagraphElement>(null);
  const words = heldText.data?.text;
  // Its button is gone: the keyboard goes on from the text.
  useEffect(() => {
    if (words !== undefined) text.current?.focus({ preventScroll: true });
  }, [words]);
  const email = { threadId, itemId: item.id };
  return (
    <>
      <p className="agp-mail__why ac-iconline">
        <Icon name="shield" size={16} />
        <span>{heldLine(t, item.reason, agent.name)}</span>
      </p>
      {(item.releasable || words === undefined) && (
        <span className="ac-acts agp-mail__acts">
          {item.releasable && (
            <Button
              size="sm"
              loading={release.isPending}
              onClick={() =>
                release.mutate(email, {
                  onSuccess: () => {
                    onReleased();
                    toast.show(t("agentEmail.spam.moved", agentGrammar(agent.name)));
                  },
                })
              }
            >
              {t("agentEmail.spam.not")}
            </Button>
          )}
          {words === undefined && (
            <Button
              size="sm"
              variant="ghost"
              loading={heldText.isPending}
              disabled={release.isPending}
              onClick={() => heldText.mutate(email)}
            >
              {t("agentEmail.spam.show")}
            </Button>
          )}
        </span>
      )}
      {words !== undefined && (
        <p ref={text} tabIndex={-1} className="agp-mail__text agp-mail__text--held">
          {sentText(words) || t("agentEmail.spam.noText")}
        </p>
      )}
    </>
  );
}
