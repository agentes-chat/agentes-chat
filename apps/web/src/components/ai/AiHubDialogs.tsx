import type {
  AccountAudience,
  AccountAudienceMode,
  AccountOrderGroup,
  AccountPermissions,
  AiHub,
  AiHubAccount,
  PlanAccountUsage,
  PlanUsage,
} from "@agenteschat/client";
import {
  keys as queryKeys,
  useAccountOrder,
  useAiAccounts,
  usePlanUsage,
  useRoles,
  useSetAccountPermissions,
  useSetKeyFallback,
} from "@agenteschat/client";
import { groupPlans, offersSignInAgain, orderAccounts, orderPlaces } from "@agenteschat/client/lib/ai-accounts";
import { accountShortName } from "@agenteschat/client/lib/ai-choice";
import { computerNameOf } from "@agenteschat/client/lib/computer";
import { errorText } from "@agenteschat/client/lib/errors";
import { firstName, formatTokensShort, formatUsd, joinNames } from "@agenteschat/client/lib/format";
import {
  accountName,
  accountShares,
  accountWhose,
  groupUsageAccounts,
  notSharedText,
  noWindowsText,
  planMeterText,
} from "@agenteschat/client/lib/plan-usage";
import { planName } from "@agenteschat/client/lib/plans";
import { isEveryone, sortRoles } from "@agenteschat/client/lib/roles";
import { isPersonal } from "@agenteschat/client/lib/workspace-mode";
import {
  agentGradient,
  Button,
  Checkbox,
  Dialog,
  DialogFooter,
  DialogSearchList,
  InfoHint,
  Locked,
  PlanMeter,
  ProviderLogo,
  planLevel,
  planLine,
  Section,
  Select,
  SettingRow,
  Switch,
} from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { PlanModels } from "@/components/PlanModels";
import { AgentShares, HandoffNudge, KindShares } from "@/components/PlanUsage";
import { colorOf } from "@/components/Sky";
import { useDirectory } from "@/hooks/useDirectory";
import { splitUsage } from "@/lib/plan-usage";
import { useToast } from "@/lib/toast";
import { useOrderMoves } from "./AccountOrder";
import { AccountMenu, AccountNotes, AgainDialog } from "./AiAccounts";
import { facts, lead, makerOf } from "./AiHub";

/* The dialogs "Contas de IA" opens (`AiHub.tsx`), loaded on their first open. */

/**
 * An account's use, in its detail: its windows (split in each agent's color where the agents' list explains them), its
 * models at a limit of their own, near the limit why when handoffs led, then its agents and its kinds of use biggest
 * first, and the month's tokens.
 */
function AccountUse({
  used,
  usage,
  provider,
  money,
}: {
  /** The usage views' row of the account: its agents' parts. */
  used: PlanAccountUsage | undefined;
  /** Its newest windows, where the usage views have none. */
  usage: PlanUsage | null;
  provider: string | null;
  money: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const text = planMeterText(t, i18n.language);
  const shown = used?.usage ?? usage;
  const shares = used ? accountShares(used) : null;
  const listed = Boolean(shares && shares.shown.length > 0);
  const window = shares?.window ? text.short(shares.window) : null;
  const line = shown ? planLine(shown, text) : null;
  return (
    <>
      {used?.usage && listed ? (
        <PlanMeter usage={splitUsage(used.usage, (id) => agentGradient(colorOf(dir.agentById.get(id))))} text={text} />
      ) : (
        shown && <PlanMeter usage={shown} text={text} />
      )}
      <PlanModels usage={shown} provider={provider} />
      {used && line && line.state !== "ok" && <HandoffNudge account={used} />}
      {used && shares && listed && (
        <>
          <AgentShares shares={shares} window={window} />
          <KindShares account={used} window={window} />
        </>
      )}
      {used && used.monthTokens > 0 && (
        <div className="plan-details__facts">
          {t("usageViews.monthTokens", { tokens: formatTokensShort(t, i18n.language, used.monthTokens) })}
          {money && typeof used.equivalentUsd === "number"
            ? ` · ${t("usageViews.equivalent", { amount: formatUsd(i18n.language, used.equivalentUsd) })}`
            : null}
        </div>
      )}
    </>
  );
}

/** The computer's own sign-in ("Conta deste computador"): its use alone, since it has no permissions of its own. */
export function OwnSignInDialog({
  used,
  money,
  onClose,
}: {
  used: PlanAccountUsage;
  money: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={accountName(t, used)}
      subtitle={[used.plan ? planName(used.plan) : null, accountWhose(t, used)].filter(Boolean).join(" · ")}
      leading={<ProviderLogo id={used.provider ?? used.kind} size="sm" off={used.signedOut} />}
      closeLabel={t("common.close")}
      size="sm"
      className="aa-detail"
    >
      <div className="ac-dialog__body">
        <Section
          title={t("aiHub.detail.limits")}
          info={{ name: t("common.about", { label: t("aiHub.detail.limits") }), text: t("usageViews.estimate") }}
        >
          {used.usage ? (
            <AccountUse used={used} usage={null} provider={used.provider} money={money} />
          ) : (
            <p className="plan-empty">{noWindowsText(t, used)}</p>
          )}
        </Section>
      </div>
    </Dialog>
  );
}

type Permission = keyof AccountPermissions;
const MODES: readonly AccountAudienceMode[] = ["owner", "admins", "roles", "people", "everyone"];

/** An account opened: its limits, its permissions, its actions behind ⋯. */
export function AccountDialog({ logins, onClose }: { logins: readonly AiHubAccount[]; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const dir = useDirectory(org.id);
  const roles = useRoles(org.id);
  const save = useSetAccountPermissions(org.id);
  const [picking, setPicking] = useState<{ which: Permission; mode: "roles" | "people" } | null>(null);
  const a = lead(logins);
  const owner = a.mine ? null : firstName(a.ownerName ?? "");
  const roleName = (id: string) => roles.data?.roles.find((r) => r.id === id)?.name ?? "";
  const modeLabel = (which: Permission, mode: AccountAudienceMode) => {
    if (which === "reply" && mode === "owner") return t("aiHub.modes.replyOwner");
    if (mode === "owner") return owner ? t("aiHub.modes.ownerOf", { name: owner }) : t("aiHub.modes.owner");
    if (mode === "admins") return owner ? t("aiHub.modes.adminsOf", { name: owner }) : t("aiHub.modes.admins");
    return t(`aiHub.modes.${mode}`);
  };
  const valueLabel = (which: Permission, p: AccountAudience) =>
    p.mode === "roles" && p.roleIds.length
      ? joinNames(p.roleIds.map(roleName).filter(Boolean), t)
      : p.mode === "people" && p.userIds.length
        ? joinNames(
            p.userIds.map((id) => firstName(dir.memberById.get(id)?.name ?? "")),
            t,
          )
        : modeLabel(which, p.mode);
  const set = (which: Permission, next: AccountAudience) =>
    save.mutate(
      { accountId: a.id, permissions: { [which]: next } },
      {
        onSuccess: () => toast.show(t("aiHub.detail.saved")),
        onError: (e) => toast.show(errorText(t, e), "error"),
      },
    );
  const choose = (which: Permission, mode: AccountAudienceMode) => {
    if (mode === "roles" || mode === "people") return setPicking({ which, mode });
    if (mode === a.permissions[which].mode) return;
    set(which, { mode, userIds: [], roleIds: [] });
  };
  const claude = a.kind === "claude_code" && !a.provider;
  const rows: { which: Permission; may: boolean }[] = [
    { which: "manage", may: a.rights.canSetManage },
    { which: "use", may: a.rights.canManage },
    { which: "reply", may: a.rights.canReplyAll },
  ];
  const title = accountShortName(t, a);
  const more = t("aiHub.detail.more", { name: title });
  const qc = useQueryClient();
  const [again, setAgain] = useState(false);
  const account = groupPlans(logins)[0];
  // Signed out, the account thinks for nobody: what it needs is the way back in, never its last limits.
  const signedOut = a.status !== "active";
  const mayAgain = a.mine && logins.some(offersSignInAgain);
  // Who used it, from the usage views: the same split the Usage tab showed, now here with its account.
  const ai = useAiAccounts(org.id);
  const planUsage = usePlanUsage(org.id);
  const used = groupUsageAccounts(
    (planUsage.data?.accounts ?? []).filter((u) => u.accountId !== null && logins.some((l) => l.id === u.accountId)),
    ai.data,
  )[0];
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      subtitle={[makerOf(t, a), facts(t, a)].filter(Boolean).join(" · ")}
      leading={<ProviderLogo id={a.provider ?? a.kind} size="sm" off={a.status !== "active"} />}
      actions={<AccountMenu logins={logins} canManage={a.rights.canManage} label={more} />}
      closeLabel={t("common.close")}
      size="sm"
      className="aa-detail"
    >
      <Locked when={save.isPending}>
        <div className="ac-dialog__body">
          <AccountNotes
            logins={logins}
            title={title}
            {...(mayAgain
              ? {
                  signIn: (
                    <Button size="sm" variant="primary" onClick={() => setAgain(true)}>
                      {t("aiAccounts.page.signInAgain")}
                    </Button>
                  ),
                }
              : {})}
          />
          {!signedOut && (
            <Section
              title={t("aiHub.detail.limits")}
              info={{ name: t("common.about", { label: t("aiHub.detail.limits") }), text: t("usageViews.estimate") }}
            >
              {a.usage || used?.usage ? (
                <AccountUse used={used} usage={a.usage} provider={a.provider} money={planUsage.data?.money ?? false} />
              ) : (
                <p className="plan-empty">{notSharedText(t, a) ?? t("aiHub.detail.noLimits")}</p>
              )}
            </Section>
          )}
          <Section title={t("aiHub.detail.permissions")}>
            {rows.map(({ which, may }) => {
              const p = a.permissions[which];
              const name = t(`aiHub.detail.${which}`);
              const hint = [
                t(`aiHub.detail.${which}Hint`),
                claude && which !== "manage" ? t("aiHub.detail.claudeTerms") : "",
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <SettingRow
                  key={which}
                  title={name}
                  hint={{ name: t("common.about", { label: name }), text: hint }}
                  status={t(`aiHub.detail.${which}Line`)}
                >
                  <Select<AccountAudienceMode>
                    size="sm"
                    align="end"
                    aria-label={name}
                    value={p.mode}
                    disabled={!may || save.isPending}
                    onValueChange={(mode) => choose(which, mode)}
                    options={MODES.map((m) => ({ value: m, label: modeLabel(which, m) }))}
                    renderValue={() => <span className="ac-select__text">{valueLabel(which, p)}</span>}
                  />
                </SettingRow>
              );
            })}
          </Section>
        </div>
      </Locked>
      {again && account && (
        <AgainDialog
          account={account}
          onClose={() => setAgain(false)}
          onDone={() => {
            setAgain(false);
            for (const key of [queryKeys.aiAccounts(org.id), queryKeys.planUsage(org.id), queryKeys.agents(org.id)])
              void qc.invalidateQueries({ queryKey: key });
          }}
        />
      )}
      {picking && (
        <PickDialog
          mode={picking.mode}
          ownerId={a.ownerId}
          start={a.permissions[picking.which].mode === picking.mode ? a.permissions[picking.which] : null}
          title={t(`aiHub.detail.${picking.which}`)}
          onClose={() => setPicking(null)}
          onSave={(ids) => {
            set(picking.which, {
              mode: picking.mode,
              userIds: picking.mode === "people" ? ids : [],
              roleIds: picking.mode === "roles" ? ids : [],
            });
            setPicking(null);
          }}
        />
      )}
    </Dialog>
  );
}

/** "Cargos" or "Pessoas": who besides the account's owner, with a check each. */
function PickDialog({
  mode,
  ownerId,
  start,
  title,
  onClose,
  onSave,
}: {
  mode: "roles" | "people";
  ownerId: string | null;
  start: AccountAudience | null;
  title: string;
  onClose: () => void;
  onSave: (ids: string[]) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const roles = useRoles(org.id);
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    new Set(mode === "roles" ? (start?.roleIds ?? []) : (start?.userIds ?? [])),
  );
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const all =
    mode === "roles"
      ? sortRoles((roles.data?.roles ?? []).filter((r) => !isEveryone(r))).map((r) => ({ id: r.id, name: r.name }))
      : dir.members.filter((m) => m.userId !== ownerId).map((m) => ({ id: m.userId, name: m.name }));
  const shown = all.filter((x) => !query || x.name.toLowerCase().includes(query));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      description={t(mode === "roles" ? "aiHub.detail.pickRoles" : "aiHub.detail.pickPeople")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogSearchList
        query={q}
        onQueryChange={setQ}
        search={all.length > 8}
        searchLabel={t(mode === "roles" ? "aiHub.detail.searchRoles" : "aiHub.detail.searchPeople")}
        searchPlaceholder={t(mode === "roles" ? "aiHub.detail.searchRoles" : "aiHub.detail.searchPeople")}
        listLabel={title}
        isEmpty={shown.length === 0}
        emptyText={t("aiHub.detail.nobody")}
      >
        {shown.map((x) => {
          const id = `aa-pick-${x.id}`;
          return (
            <label key={x.id} htmlFor={id} className="scope-row">
              <Checkbox id={id} checked={picked.has(x.id)} onCheckedChange={(on) => toggle(x.id, on)} />
              <span className="scope-row__text">
                <span>{x.name}</span>
              </span>
            </label>
          );
        })}
      </DialogSearchList>
      <DialogFooter bar>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={picked.size === 0} onClick={() => onSave([...picked])}>
          {t("common.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/**
 * "Ordem de uso": one box per maker and computer, its accounts numbered first to last (whoever may move one drags it
 * by its place, or presses the place for Mover para cima / para baixo), a signed-out one skipped at the end; then the
 * switch that goes on with the API key once every plan is at its limit.
 */
export function OrderDialog({ hub, onClose }: { hub: AiHub; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const fallback = useSetKeyFallback(org.id);
  // The order's own view: a move updates it at once.
  const groups = useAccountOrder(org.id).data?.groups ?? hub.order;
  const several = new Set(groups.map((g) => g.machineId)).size > 1 || groups.length > 1;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("aiHub.order.title")}
      description={t("aiHub.order.sub")}
      closeLabel={t("common.close")}
      className="aa-order"
    >
      <div className="ac-dialog__body">
        {groups.map((g) => (
          <OrderGroup key={`${g.machineId}:${g.kind}`} group={g} computer={several} />
        ))}
        <Section divider>
          <SettingRow
            title={t("aiHub.order.fallback")}
            hint={{
              name: t("common.about", { label: t("aiHub.order.fallback") }),
              text: t("aiHub.order.fallbackHint"),
            }}
            htmlFor="aa-fallback"
          >
            <Switch
              id="aa-fallback"
              checked={hub.keyFallback}
              disabled={!hub.canConfigure || fallback.isPending}
              onCheckedChange={(on) => fallback.mutate(on, { onError: (e) => toast.show(errorText(t, e), "error") })}
            />
          </SettingRow>
        </Section>
      </div>
    </Dialog>
  );
}

/** One maker's accounts on one computer, in their order: the placed first, the skipped after. */
function OrderGroup({ group, computer }: { group: AccountOrderGroup; computer: boolean }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const { place, drop } = useOrderMoves(org.id, group);
  const blocks = orderAccounts(group.accounts);
  const places = orderPlaces(group.accounts);
  // A row goes by its first login, which the grip names; moving it moves the whole account.
  const rows = [...blocks.filter((_, i) => places[i] !== null), ...blocks.filter((_, i) => places[i] === null)].map(
    (b) => b[0] as (typeof b)[number],
  );
  // Alone in its order, an account has nothing to move past: its number, no grip.
  const alone = places.filter((n) => n !== null).length < 2;
  const maker = t(`aiAccounts.connect.${group.kind}`);
  const name = computer
    ? t("aiHub.order.group", {
        maker,
        computer: computerNameOf(t, org.name, group.computer, isPersonal(org)),
      })
    : maker;
  const text = planMeterText(t, i18n.language);
  return (
    <div className="plan-order">
      <div className="plan-order__head">
        <div className="plan-order__title ac-iconline">
          <ProviderLogo id={group.kind} size="xs" />
          <span className="ac-hintline">
            <span>{name}</span>
            <InfoHint name={t("common.about", { label: name })}>{t("usageViews.order.hint")}</InfoHint>
          </span>
        </div>
      </div>
      {rows.map((a) => {
        const title = accountShortName(t, a);
        const skipped = places[blocks.findIndex((b) => b.includes(a))] === null;
        const line = a.usage ? planLine(a.usage, text) : null;
        const limited = line?.state === "limited";
        const state =
          a.status !== "active"
            ? { level: "almost", text: t("aiHub.order.signedOut") }
            : skipped
              ? { level: "", text: t("aiHub.order.skipped") }
              : limited
                ? { level: "limited", text: line?.alert ?? "" }
                : line?.top
                  ? { level: planLevel(line.top.used, false), text: `${text.short(line.top)} ${line.top.used}%` }
                  : null;
        const sub = [
          a.plan ? planName(a.plan) : null,
          a.ownerName ? t("aiHub.of", { name: firstName(a.ownerName) }) : null,
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <div key={a.id} className="plan-row plan-row--placed" data-skipped={skipped || undefined} {...drop(a.id)}>
            {alone ? (
              <span className="plan-row__place" aria-hidden={skipped || undefined}>
                {skipped ? "" : 1}
              </span>
            ) : (
              place(a.id, title)
            )}
            <div className="plan-row__head">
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
              {state && (
                <span className="aa-state" data-level={state.level}>
                  {state.text}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
