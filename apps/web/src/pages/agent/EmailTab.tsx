import {
  type AgentEmailFilter,
  type AgentEmailState,
  type AgentEmailThread,
  useAgentEmail,
  useAgentEmailMutations,
  useAgentEmailSettings,
} from "@agenteschat/client";
import { EMAIL_SEARCH_MAX, EMAIL_START_MAX, emailWho } from "@agenteschat/client/lib/agent-email";
import { listTime } from "@agenteschat/client/lib/format";
import { agentGrammar } from "@agenteschat/client/lib/grammar";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { sentLine } from "@agenteschat/client/lib/text";
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  Icon,
  Notice,
  Refreshing,
  SearchField,
  Segmented,
  Toolbar,
} from "@agenteschat/ui";
import { clipText } from "@agenteschat/ui/widgets/spec";
import { type KeyboardEvent, useDeferredValue, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentEmailHealth } from "@/components/AgentEmailHealth";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useCopy } from "@/components/machine-bits";
import { useOrg } from "@/components/org-context";
import { lookOf } from "@/lib/look";
import { softBreaks } from "@/lib/soft-breaks";
import { useAgentEdit } from "./context";
import { AgentEmailDialog } from "./EmailDialog";
import { AsksLine, EmailThread } from "./EmailThread";
import "./email.css";

const FOLDERS = ["inbox", "sent", "spam"] as const;
export type EmailFolder = (typeof FOLDERS)[number];
const FILTER = { inbox: "inbox", sent: "sent", spam: "held" } satisfies Record<EmailFolder, AgentEmailFilter>;

/**
 * Email: the agent's own address and its conversations by it (ADR 0333), in the folders every mail app has, one open at
 * a time in the same place. A row says who, what about and when, and nothing else: the rest is in the conversation.
 * Every name, subject and text here was typed by a stranger: shown as text, and with the characters that turn its
 * direction written out (`sentLine`).
 */
export function EmailTab({ mail, onMail }: { mail?: string; onMail?: (threadId: string | null) => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  const g = agentGrammar(agent.name);
  const [folder, setFolder] = useState<EmailFolder>("inbox");
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState("");
  const search = useDeferredValue(q.trim());
  const [local, setLocal] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const copy = useCopy();
  const list = useAgentEmail(org.id, agent.id, { filter: FILTER[folder], q: search });
  const settings = useAgentEmailSettings(org.id, agent.id);
  const openId = onMail ? (mail ?? null) : local;
  const open = onMail ?? setLocal;

  // Closed, the keyboard goes back to the row that opened it.
  const rows = useRef<HTMLUListElement>(null);
  const left = useRef<string | null>(null);
  useEffect(() => {
    if (openId) left.current = openId;
    else if (left.current) {
      rows.current?.querySelector<HTMLElement>(`[data-mail="${CSS.escape(left.current)}"]`)?.focus();
      left.current = null;
    }
  }, [openId]);
  // The field stands where its button was, and the button where the field was: the keyboard goes along.
  const field = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const endSearch = () => {
    setQ("");
    setSearching(false);
    requestAnimationFrame(() => opener.current?.focus());
  };
  useEffect(() => {
    if (searching) field.current?.focus();
  }, [searching]);

  const first = list.data?.pages[0];
  const threads = list.data?.pages.flatMap((page) => page.threads) ?? [];
  const state = settings.data?.state ?? agent.email?.state ?? "off";
  const address = settings.data?.address ?? agent.email?.address ?? null;
  const writers = settings.data?.writers;
  const counts = first?.counts;

  if (openId)
    return (
      <EmailThread
        key={openId}
        id={openId}
        row={threads.find((thread) => thread.id === openId)}
        writers={writers}
        folder={folder}
        onBack={() => open(null)}
      />
    );

  // On its way back from a folder or a search with nothing in it, the list isn't empty: it hasn't come yet.
  const coming = list.isPlaceholderData && threads.length === 0;
  const any = threads.length > 0 || coming || folder !== "inbox" || Boolean(search) || Boolean(counts?.all);
  const paused = first?.notice === "workspace_paused" && (state === "on" || state === "creating");
  const folders = (
    <Segmented
      size="sm"
      label={t("agentEmail.show")}
      value={folder}
      onValueChange={setFolder}
      options={FOLDERS.map((value) => ({
        value,
        label: t(`agentEmail.folder.${value}`),
        count: (value === "inbox" ? counts?.unread : value === "spam" ? counts?.held : undefined) || undefined,
      }))}
    />
  );
  const cog = (
    <Button
      size="sm"
      variant="ghost"
      iconOnly
      icon="cog"
      aria-label={t("agentEmail.settings")}
      title={t("agentEmail.settings")}
      onClick={() => setSettingsOpen(true)}
    />
  );
  return (
    <Card as="section" className="agp-card" aria-label={t("agentPage.tabs.email")}>
      {searching ? (
        <Toolbar
          size="sm"
          search={
            <SearchField
              ref={field}
              size="sm"
              data-esc-own
              maxLength={EMAIL_SEARCH_MAX}
              aria-label={t(`agentEmail.searchIn.${folder}`)}
              placeholder={t(`agentEmail.searchIn.${folder}`)}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && endSearch()}
              onClear={endSearch}
              clearLabel={t("filters.clearSearch")}
            />
          }
          actions={cog}
        >
          {folders}
        </Toolbar>
      ) : (
        <CardHeader
          title={
            address ? (
              <Button
                variant="bare"
                className="agp-mail__address"
                title={t("agentEmail.copy")}
                onClick={() => void copy(address, t("agentEmail.copied"))}
              >
                <span>{softBreaks(address, "@.")}</span>
                <Icon name="copy" size={16} className="agp-mail__copy" label={t("agentEmail.copy")} />
              </Button>
            ) : (
              t("agentPage.tabs.email")
            )
          }
          action={
            any || list.isLoading ? (
              <span className="agp-mail__tools">
                {folders}
                <span className="ac-acts ac-acts--icons">
                  <Button
                    ref={opener}
                    size="sm"
                    variant="ghost"
                    iconOnly
                    icon="search"
                    aria-label={t("agentEmail.search")}
                    title={t("agentEmail.search")}
                    onClick={() => setSearching(true)}
                  />
                  {cog}
                </span>
              </span>
            ) : (
              <span className="ac-acts ac-acts--icons">{cog}</span>
            )
          }
        />
      )}
      {/* One at a time, the one that stops the most first. */}
      {paused ? (
        <CannotAnswer why="workspace_paused" />
      ) : any && state !== "on" ? (
        <NotOn state={state} address={address} over />
      ) : first?.notice === "plan" && state === "on" && first.health?.status !== "paused" ? (
        <CannotAnswer why="plan" />
      ) : (
        <AgentEmailHealth health={first?.health} />
      )}
      {folder === "inbox" && !search && first?.asks && (
        <AsksLine approvalId={first.asks.approvalId}>
          {t("agentEmail.asks", { ...g, count: first.asks.count })}
        </AsksLine>
      )}
      <Refreshing busy={list.isPlaceholderData} label={t("common.loading")}>
        {list.isLoading || coming ? (
          <LoadingList avatar={false} />
        ) : list.isError && !list.data ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : threads.length > 0 ? (
          <ul className="agp-list agp-mail" ref={rows} onKeyDown={moveRow}>
            {threads.map((thread) => (
              <li key={thread.id}>
                <EmailRow thread={thread} sent={folder === "sent"} onOpen={() => open(thread.id)} />
              </li>
            ))}
          </ul>
        ) : search ? (
          <EmptyState
            size="inline"
            actions={
              <Button size="sm" onClick={endSearch}>
                {t("filters.clearSearch")}
              </Button>
            }
          >
            {t("common.noMatch", { q: search })}
          </EmptyState>
        ) : any ? (
          <EmptyState size="panel" title={t(`agentEmail.empty.${folder}`)}>
            {folder === "spam" ? t("agentEmail.empty.heldText", g) : undefined}
          </EmptyState>
        ) : state === "on" ? (
          <EmptyState size="panel" agent={lookOf(agent) ?? true} title={t("agentEmail.empty.title")}>
            {t(
              writers === "team"
                ? "agentEmail.empty.textTeam"
                : writers !== "list"
                  ? "agentEmail.empty.text"
                  : settings.data?.writerRules.length
                    ? "agentEmail.empty.textList"
                    : "agentEmail.nobody",
              { ...g, org: org.name, address },
            )}
          </EmptyState>
        ) : (
          <NotOn state={state} address={address} />
        )}
      </Refreshing>
      {list.hasNextPage && threads.length > 0 && (
        <div className="agp-files__more">
          <Button size="sm" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {t("drive.loadMore")}
          </Button>
        </div>
      )}
      <AgentEmailDialog agent={agent} open={settingsOpen} onOpenChange={setSettingsOpen} />
    </Card>
  );
}

/** Up and down go from row to row, as in every mail app. */
function moveRow(e: KeyboardEvent<HTMLUListElement>) {
  const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
  if (!step) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-mail]")];
  const next = all[all.indexOf(document.activeElement as HTMLElement) + step];
  if (!next) return;
  e.preventDefault();
  next.focus();
}

/**
 * One conversation on one line, or two in a narrow list: who, what about and how it starts, when. Read or not is the
 * dot and the weight of the name, and the only other mark is that it waits for the person who looks.
 */
function EmailRow({ thread, sent, onOpen }: { thread: AgentEmailThread; sent: boolean; onOpen: () => void }) {
  const { t, i18n } = useTranslation();
  const { agent } = useAgentEdit();
  const unread = Boolean(thread.unread) && !sent;
  const start = clipText(sentLine(thread.snippet), EMAIL_START_MAX);
  return (
    <Button
      variant="bare"
      data-mail={thread.id}
      data-unread={unread || undefined}
      className="agp-mail__row"
      onClick={onOpen}
    >
      {unread && <span className="agp-mail__dot" role="img" aria-label={t("agentEmail.unread")} />}
      <span className="agp-mail__name">{emailWho(thread.name, thread.address)}</span>
      <span className="agp-mail__words">
        {sentLine(thread.subject) || t("approval.email.noSubject")}
        {start && (
          <span className="agp-mail__start">
            {" "}
            {/* In Sent the words are always the agent's. */}
            {thread.lastIsOurs && !sent && `${agent.name}: `}
            {start}
          </span>
        )}
      </span>
      <span className="agp-mail__end">
        {thread.state === "waiting" && thread.mine && (
          <Icon name="waiting" size={14} inline className="agp-mail__waits" label={t("agentEmail.waitingYou")} />
        )}
        <span>{listTime(t, i18n.language, thread.at)}</span>
      </span>
    </Button>
  );
}

/** The agent takes no email now: switched off, its address on the way, or not made yet. `over`: above its email. */
function NotOn({ state, address, over }: { state: AgentEmailState; address: string | null; over?: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  const { update } = useAgentEmailMutations(org.id);
  const g = agentGrammar(agent.name);
  const title = t(
    state === "creating"
      ? "agentEmail.creating.title"
      : state === "failed"
        ? "agentEmail.failed.title"
        : "agentEmail.off.title",
    g,
  );
  const text =
    state === "creating"
      ? t("agentEmail.creating.text")
      : state === "failed"
        ? t("agentEmail.failed.text")
        : address
          ? t("agentEmail.off.text", { address })
          : t("agentEmail.off.textNew", g);
  const action = state !== "creating" && (
    <Button
      size={over ? "sm" : undefined}
      variant={over ? undefined : "primary"}
      icon={state === "off" ? "mail" : undefined}
      loading={update.isPending}
      onClick={() => update.mutate({ agentId: agent.id, enabled: true })}
    >
      {t(state === "failed" ? "common.retry" : "agentEmail.off.turnOn")}
    </Button>
  );
  return over ? (
    <Notice icon="mail" title={title} action={action || undefined} />
  ) : (
    <EmptyState size="panel" agent={lookOf(agent) ?? true} title={title} actions={action || undefined}>
      {text}
    </EmptyState>
  );
}

/** Why it answers nobody outside the workspace now. */
function CannotAnswer({ why }: { why: "plan" | "workspace_paused" }) {
  const { t } = useTranslation();
  const { agent, can, goTo, openWork } = useAgentEdit();
  const g = agentGrammar(agent.name);
  if (why === "workspace_paused")
    return (
      <Notice tone="warn" icon="pause">
        {t("agentEmail.notice.workspacePaused", g)}
      </Notice>
    );
  return (
    <Notice
      tone="warn"
      icon="alert"
      action={
        can("brain") ? (
          <Button size="sm" onClick={() => (isRightHand(agent) ? goTo("settings") : openWork("brain"))}>
            {t("agentEmail.notice.changePlan")}
          </Button>
        ) : undefined
      }
    >
      {t("agentEmail.notice.plan", g)}
    </Notice>
  );
}
