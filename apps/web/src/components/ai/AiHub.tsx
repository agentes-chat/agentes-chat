import type { AiHubAccount, MachineAccount, PlanAccountUsage, PlanUsage } from "@agenteschat/client";
import { useAiAccounts, useAiHub, useAiStatus, useApi, useMe, usePlanUsage } from "@agenteschat/client";
import { removableLogins } from "@agenteschat/client/lib/ai-accounts";
import { accountShortName, hubAccountsInOrder } from "@agenteschat/client/lib/ai-choice";
import { firstName, namesText } from "@agenteschat/client/lib/format";
import { aiStateOf, connectsPlanFor } from "@agenteschat/client/lib/no-ai";
import { accountName, accountWhose, planMeterText } from "@agenteschat/client/lib/plan-usage";
import { planName, planOf } from "@agenteschat/client/lib/plans";
import {
  AvatarStack,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Icon,
  List,
  Meter,
  PLAN_ALMOST,
  ProviderLogo,
  planLevel,
  planLine,
} from "@agenteschat/ui";
import type { TFunction } from "i18next";
import { type ReactNode, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { PlanHold, usePlanHold } from "@/components/ai/plan-hold";
import { useConnectAi, useMayConnectAi } from "@/components/connect-ai-context";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { RemoveGrokLogins } from "@/components/PlanUsage";
import { useDirectory } from "@/hooks/useDirectory";
import { useRightHandLook } from "@/hooks/useRightHandLook";
import "@/components/plan-usage.css";
import "./ai-hub.css";
import { lazyDialog } from "@/lib/lazy-dialog";

const LazyAccountDialog = lazyDialog(() => import("./AiHubDialogs").then((m) => m.AccountDialog));
const LazyOwnSignInDialog = lazyDialog(() => import("./AiHubDialogs").then((m) => m.OwnSignInDialog));
const LazyOrderDialog = lazyDialog(() => import("./AiHubDialogs").then((m) => m.OrderDialog));

/*
 * Configurações › IA e uso › "Contas de IA": one list of everything the agents think with, in the account picker's
 * groups: the viewer's accounts, the team's, then the workspace's API keys (`keys`). An account is one quiet line (its
 * maker's mark, its name, its plan and whose it is, the agents that think with it, its state at the end) that opens
 * it: its limits and its three permissions (Gerenciar, Usar em agentes, Atender todos), with its actions behind ⋯.
 * "Adicionar conta" (Connect) adds a plan or a key; "Ordem de uso" opens which account the agents go to next at a
 * limit, and the API-key switch.
 */

/** The login that speaks for an account: the one shared by its agents, else its first. */
export const lead = <A extends MachineAccount>(logins: readonly A[]): A =>
  logins.find((l) => l.shared === true) ?? (logins[0] as A);

/** The newest usage any of an account's logins read: they share one plan's windows. */
const newestUsage = (logins: readonly AiHubAccount[]) =>
  logins
    .map((l) => l.usage)
    .filter((u): u is NonNullable<typeof u> => u !== null)
    .sort((x, y) => Date.parse(y.at) - Date.parse(x.at))[0] ?? null;

/** "Max · de João": its plan, whose it is (the viewer's own needs no name: it is in "Suas contas"). */
export function facts(t: TFunction, a: AiHubAccount): string {
  return [
    a.plan ? planName(a.plan) : null,
    a.ownerName && !a.mine ? t("aiHub.of", { name: firstName(a.ownerName) }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The maker: a coding plan's own name, else its program's ("Claude", "ChatGPT"). */
export const makerOf = (t: TFunction, a: Pick<MachineAccount, "kind" | "provider">) =>
  planOf(a.provider)?.label ?? t(`aiAccounts.connect.${a.kind}`);

/** The state at a line's end: on hold by its provider, signed out, only its owner's, else its window closest to the limit. */
function AccountState({ a, meter }: { a: AiHubAccount; meter: boolean }) {
  const { t, i18n } = useTranslation();
  if (a.status === "active" && a.hold)
    return (
      <span className="aa-state" data-level="limited">
        {t("aiAccounts.held.state")}
      </span>
    );
  if (a.status !== "active")
    return (
      <span className="aa-state" data-level="almost">
        {t("aiAccounts.useReason.signed_out")}
      </span>
    );
  if (!a.rights.canUse && a.rights.useReason)
    return (
      <span className="aa-state">
        {t(`aiAccounts.useReason.${a.rights.useReason}`, { owner: firstName(a.ownerName ?? "") })}
      </span>
    );
  const text = planMeterText(t, i18n.language);
  const line = a.usage ? planLine(a.usage, text) : null;
  if (!line) return null;
  const limited = line.state === "limited";
  if (!line.top || !meter)
    return line.top || limited ? (
      <span className="aa-state" data-level={line.top ? planLevel(line.top.used, limited) : "limited"}>
        {limited ? line.alert : line.top ? `${text.short(line.top)} ${line.top.used}%` : ""}
      </span>
    ) : null;
  return (
    <span
      className="ac-planmeter ac-planmeter--compact plan-row__meter"
      data-level={planLevel(line.top.used, limited)}
      title={line.title}
    >
      <span className="ac-planmeter__line">{limited ? line.alert : `${text.short(line.top)} ${line.top.used}%`}</span>
      <Meter value={line.top.used} max={100} label={text.window(line.top)} marks={[PLAN_ALMOST]} />
    </span>
  );
}

/** A computer's own sign-in's state at its line's end: signed out, else its window closest to the limit. */
function UsageState({ usage, signedOut }: { usage: PlanUsage | null; signedOut: boolean }) {
  const { t, i18n } = useTranslation();
  if (signedOut)
    return (
      <span className="aa-state" data-level="almost">
        {t("aiAccounts.useReason.signed_out")}
      </span>
    );
  const text = planMeterText(t, i18n.language);
  const line = usage ? planLine(usage, text) : null;
  if (!line?.top) return null;
  const limited = line.state === "limited";
  return (
    <span
      className="ac-planmeter ac-planmeter--compact plan-row__meter"
      data-level={planLevel(line.top.used, limited)}
      title={line.title}
    >
      <span className="ac-planmeter__line">{limited ? line.alert : `${text.short(line.top)} ${line.top.used}%`}</span>
      <Meter value={line.top.used} max={100} label={text.window(line.top)} marks={[PLAN_ALMOST]} />
    </span>
  );
}

/** "Lia e Dev pensam com ela": the agents an account thinks for, their faces first. */
function AccountAgents({ logins }: { logins: readonly AiHubAccount[] }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const ids = [...new Set(logins.flatMap((l) => l.usedByIds ?? []))];
  const names = [...new Set(logins.flatMap((l) => l.usedBy))];
  if (names.length === 0) return <span className="aa-agents">{t("aiHub.thinksNone")}</span>;
  return (
    <span className="aa-agents">
      {ids.length > 0 && (
        <AvatarStack aria-hidden="true">
          {ids.slice(0, 4).map((id) => (
            <AgentAvatar key={id} agentId={id} name={dir.agentById.get(id)?.name ?? ""} size="xs" />
          ))}
        </AvatarStack>
      )}
      <span>{t("aiHub.thinks", { count: names.length, names: namesText(t, names, 2) })}</span>
    </span>
  );
}

/**
 * "Contas de IA": the accounts card, in groups (the viewer's, the team's, the API keys: `keys`, drawn by Settings),
 * opening each account and the order of use.
 */
export function AiAccountsTab({ keys }: { keys?: ReactNode }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const me = useMe();
  const { hub, loading, error, refetch } = useAiHub(org.id);
  const ai = useAiAccounts(org.id);
  const status = useAiStatus(org.id);
  const dir = useDirectory(org.id);
  const look = useRightHandLook();
  const connectAi = useConnectAi();
  const mayConnect = useMayConnectAi();
  const hold = usePlanHold();
  const planUsage = usePlanUsage(org.id);
  const [open, setOpen] = useState<string | null>(null);
  const [ownOpen, setOwnOpen] = useState<string | null>(null);
  const [ordering, setOrdering] = useState(false);
  // Looking at the plans: their usage is looked up again (it comes back as `machine.updated`).
  useEffect(() => {
    void api.machines.refreshAccountUsage(org.id).catch(() => undefined);
  }, [api, org.id]);
  if (loading)
    return (
      <Card>
        <LoadingList count={3} avatar={false} trailing />
      </Card>
    );
  if (!hub)
    return (
      <Card>
        <ErrorState error={error} onRetry={() => void refetch()} />
      </Card>
    );
  const blocks = hubAccountsInOrder(hub.accounts, me.data?.user.id ?? "");
  const grokLogins = removableLogins(ai.data?.accounts ?? [], "grok");
  const shown = blocks.find((b) => b.some((l) => l.id === open));
  const connect = connectAi && mayConnect && !hold && (
    <Button size="sm" icon="plus" onClick={() => addAccount()}>
      {t("aiHub.choice.add")}
    </Button>
  );
  // A computer's own sign-in ("Conta deste computador") is no account of the hub's: a line of its own, its use alone.
  const own = (planUsage.data?.accounts ?? []).filter((u) => u.accountId === null);
  const ownShown = own.find((u) => u.key === ownOpen);
  // No plan yet: the empty state invites one (over the keys, if any), its button the way in.
  const nothing = blocks.length === 0 && own.length === 0;
  // The first AI, no agent yet, or agents of theirs that can't think yet: Connect an AI, which gives it to them (and
  // whose end offers another account of that maker). Once they all think, one more account, for nobody in particular
  // (the order of use).
  const theirs = dir.agents.filter((x) => connectsPlanFor(x, me.data?.user.id));
  const asleep = theirs.some((x) => (aiStateOf(status.data, x.id) ?? "no_ai") === "no_ai");
  const addAccount = () =>
    connectAi?.open(blocks.length === 0 || theirs.length === 0 || asleep || status.isPending ? {} : { account: true });
  const row = (logins: AiHubAccount[]) => {
    const a = lead(logins);
    const title = accountShortName(t, a);
    const sub = facts(t, a);
    return (
      <div key={a.id} className="plan-row">
        <button
          type="button"
          className="plan-row__head ac-foldrow__head"
          aria-haspopup="dialog"
          onClick={() => setOpen(a.id)}
        >
          <ProviderLogo id={a.provider ?? a.kind} size="sm" off={a.status !== "active"} />
          <span className="plan-acct__name">
            <span className="plan-row__title" title={title}>
              {title}
            </span>
            {sub && (
              <span className="plan-row__facts" title={sub}>
                <span className="plan-row__owner">{sub}</span>
              </span>
            )}
          </span>
          <AccountState a={{ ...a, usage: newestUsage(logins) }} meter />
          <AccountAgents logins={logins} />
          <Icon name="chevronRight" size={16} className="plan-row__chevron" />
        </button>
      </div>
    );
  };
  const ownRow = (u: PlanAccountUsage) => {
    const title = accountName(t, u);
    const sub = [u.plan ? planName(u.plan) : null, u.mine ? null : accountWhose(t, u)].filter(Boolean).join(" · ");
    return (
      <div key={u.key} className="plan-row plan-row--own">
        <button
          type="button"
          className="plan-row__head ac-foldrow__head"
          aria-haspopup="dialog"
          onClick={() => setOwnOpen(u.key)}
        >
          <ProviderLogo id={u.provider ?? u.kind} size="sm" off={u.signedOut} />
          <span className="plan-acct__name">
            <span className="plan-row__title" title={title}>
              {title}
            </span>
            {sub && (
              <span className="plan-row__facts" title={sub}>
                <span className="plan-row__owner">{sub}</span>
              </span>
            )}
          </span>
          <UsageState usage={u.usage} signedOut={u.signedOut} />
          <Icon name="chevronRight" size={16} className="plan-row__chevron" />
        </button>
      </div>
    );
  };
  const groups = [
    { key: "yours", blocks: blocks.filter((b) => lead(b).mine), own: own.filter((u) => u.mine) },
    { key: "others", blocks: blocks.filter((b) => !lead(b).mine), own: own.filter((u) => !u.mine) },
  ] as const;
  return (
    <Card aria-labelledby="sec-ai-accounts">
      <CardHeader
        id="sec-ai-accounts"
        title={t("aiHub.accounts")}
        hint={{ name: t("common.about", { label: t("aiHub.accounts") }), text: t("aiHub.accountsHint") }}
        action={
          !nothing && (
            <span className="aa-acts">
              {hub.order.length > 0 && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon="sortAsc"
                  title={t("aiHub.order.tip")}
                  aria-haspopup="dialog"
                  onClick={() => setOrdering(true)}
                >
                  {t("aiHub.order.title")}
                </Button>
              )}
              {connect}
            </span>
          )
        }
      />
      {hold && <PlanHold hold={hold} />}
      {nothing && !hold && (
        <EmptyState
          size="panel"
          agent={look}
          title={t("aiAccounts.page.emptyTitle")}
          actions={
            connectAi &&
            mayConnect && (
              <Button variant="primary" icon="plus" onClick={() => addAccount()}>
                {t("aiHub.choice.add")}
              </Button>
            )
          }
        >
          {t(mayConnect ? "usageViews.accounts.empty" : "aiAccounts.page.emptyViewer")}
        </EmptyState>
      )}
      {groups.map(
        (group) =>
          group.blocks.length + group.own.length > 0 && (
            <section key={group.key} className="aa-group" aria-label={t(`aiHub.choice.groups.${group.key}`)}>
              <p className="aa-group__label">{t(`aiHub.choice.groups.${group.key}`)}</p>
              <List className="plan-rows aa-list">
                {group.blocks.map(row)}
                {group.own.map(ownRow)}
              </List>
            </section>
          ),
      )}
      {/* One Grok login per agent is what connecting the same account for every agent left behind: the batch removal
          takes them all at once, and only ever the viewer's own. */}
      {grokLogins.length > 1 && <RemoveGrokLogins logins={grokLogins} />}
      {keys}
      <Suspense fallback={null}>
        {shown && <LazyAccountDialog logins={shown} onClose={() => setOpen(null)} />}
        {ownShown && (
          <LazyOwnSignInDialog
            used={ownShown}
            money={planUsage.data?.money ?? false}
            onClose={() => setOwnOpen(null)}
          />
        )}
        {ordering && <LazyOrderDialog hub={hub} onClose={() => setOrdering(false)} />}
      </Suspense>
    </Card>
  );
}
