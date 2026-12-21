import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { type AgentsBulkResult, setupsBefore } from "../lib/agents-bulk";
import { hubAccountsInOrder } from "../lib/ai-choice";
import { aiStateOf } from "../lib/no-ai";
import { isRightHand } from "../lib/right-hand";
import {
  type AiSource,
  type WhoRow,
  type WhoStart,
  whoAll,
  whoChanges,
  whoRows,
  whoSetAll,
  whoSetup,
} from "../lib/who-uses";
import { useAiHub } from "./ai-hub";
import { useApi } from "./context";
import { keys } from "./keys";
import { useAgentBrain, useAgents, useAgentsBulk, useAiStatus, useSetupPreview } from "./queries";
import type { AgentBrain, AgentBrainInput, AiHubAccount, AiHubKey } from "./types";

/** How Salvar went: the agents that changed, the ones that didn't, and what puts everything back. */
export interface WhoSaved {
  changed: number;
  missed: number;
  undo: (() => Promise<AgentsBulkResult>) | null;
}

/** The person's own AI for their conversation with the team's right hand, as it was. */
const mineBefore = (b: AgentBrain | undefined): AgentBrainInput =>
  b && b.brain !== "model"
    ? { scope: "mine", brain: b.brain, account: b.account, model: b.model, effort: b.effort }
    : { scope: "mine", brain: "model" };

/**
 * "Quem usa esta IA?" for an account or a key: every agent with a check, what each would do (the server's previews),
 * and Salvar. The team's right hand thinks with each person's own AI (ADR 0137 §11), so on an account its row is the
 * person's own choice for it. `source` null: nothing asked yet.
 */
export function useWhoUses(orgId: string, source: AiSource | null, o: { start?: WhoStart } = {}) {
  const api = useApi();
  const qc = useQueryClient();
  const bulk = useAgentsBulk(orgId);
  const on = source !== null;
  const { hub, loading: hubLoading, fetching } = useAiHub(orgId, on);
  const agents = useAgents(orgId, on);
  const status = useAiStatus(orgId, on);
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const [saving, setSaving] = useState(false);

  // Every login of the account (`sameAs`): the agents on any of them use it. One shared by its agents speaks for it.
  const logins: AiHubAccount[] =
    source && "account" in source && hub
      ? (hubAccountsInOrder(hub.accounts, "").find((l) => l.some((a) => a.id === source.account)) ?? [])
      : [];
  const asked = source && "account" in source ? source.account : null;
  const account = logins.find((l) => l.shared === true) ?? logins.find((l) => l.id === asked) ?? null;
  const key: AiHubKey | null = (source && "key" in source && hub?.keys.find((k) => k.id === source.key)) || null;
  const ai: { account: AiHubAccount } | { key: AiHubKey } | null = account ? { account } : key ? { key } : null;

  const listed = (agents.data ?? []).filter((a) => a.listed !== false);
  const hand = listed.find((a) => isRightHand(a));
  const theirs = new Set(account ? logins.flatMap((l) => l.usedByIds ?? []) : (key?.usedBy ?? []).map((u) => u.id));
  // Its workspace AI on this account shows as any agent's; else the row is the person's own choice for it.
  const handMine = !!hand && !!account && !theirs.has(hand.id);
  const mine = useAgentBrain(orgId, hand?.id ?? "", handMine);
  const handOn = handMine && !!mine.data?.account && logins.some((l) => l.id === mine.data?.account);
  const onIt = new Set([...theirs, ...(hand && handOn ? [hand.id] : [])]);
  const shown = listed.filter((a) => a !== hand || theirs.has(a.id) || (handMine && account?.rights.canUse === true));

  const setup = ai ? whoSetup(ai) : null;
  const off = shown.filter((a) => !onIt.has(a.id) && a !== hand).map((a) => a.id);
  const preview = useSetupPreview(orgId, setup, off);
  const onIds = account ? shown.filter((a) => onIt.has(a.id) && !(a === hand && handMine)).map((a) => a.id) : [];
  const release = useQuery({
    queryKey: [...keys.aiAccounts(orgId), "release", account?.id ?? "", onIds],
    queryFn: () => api.machines.releaseAccountAgents(orgId, account?.id ?? "", onIds, true),
    enabled: onIds.length > 0,
    retry: false,
  });

  const into = new Map((preview.data ?? []).map((r) => [r.agentId, r]));
  const out = new Map((release.data?.results ?? []).map((r) => [r.agentId, r]));
  if (hand && handMine) {
    if (handOn) out.set(hand.id, { agentId: hand.id, status: "moved", to: { kind: "api" } });
    else into.set(hand.id, { agentId: hand.id, status: "applied" });
  }
  const loading =
    on &&
    (hubLoading ||
      // Just added: the list that has it is on its way.
      (!ai && fetching) ||
      agents.isPending ||
      status.isPending ||
      (handMine && mine.isLoading) ||
      (off.length > 0 && preview.isPending) ||
      (onIds.length > 0 && release.isPending));
  const rows = whoRows({
    agents: shown,
    on: key ? new Set([...onIt, ...[...into.values()].filter((r) => r.status === "same").map((r) => r.agentId)]) : onIt,
    into,
    out,
    releases: account !== null,
    start: o.start ?? "none",
    idle: new Set(shown.filter((a) => aiStateOf(status.data, a.id) === "no_ai").map((a) => a.id)),
    picked,
  });
  const { added, removed } = whoChanges(rows);

  const refetch = () => {
    for (const k of [
      keys.agents(orgId),
      keys.agentPages(orgId),
      keys.aiStatus(orgId),
      keys.aiAccounts(orgId),
      keys.planUsage(orgId),
      [...keys.missions(orgId), "eligible"],
    ])
      void qc.invalidateQueries({ queryKey: k });
  };

  const save = async (): Promise<WhoSaved> => {
    if (!setup) return { changed: 0, missed: 0, undo: null };
    setSaving(true);
    try {
      const isMine = (id: string) => handMine && id === hand?.id;
      const adds = added.filter((id) => !isMine(id));
      const outs = removed.filter((id) => !isMine(id));
      const handTurns = [...added, ...removed].some(isMine);
      const done = adds.length ? await api.agents.applySetup(orgId, { setup, agentIds: adds }) : [];
      const gone =
        account && outs.length ? (await api.machines.releaseAccountAgents(orgId, account.id, outs)).results : [];
      const handWas = mineBefore(mine.data);
      let handDone = false;
      if (handTurns && hand && account)
        handDone = await api.agents
          .setBrain(
            orgId,
            hand.id,
            handOn ? { scope: "mine", brain: "model" } : { scope: "mine", brain: account.kind, account: account.id },
          )
          .then(
            () => true,
            () => false,
          );
      const moved = gone.filter((r) => r.status === "moved").map((r) => r.agentId);
      const changed = done.filter((r) => r.status !== "skipped" && !r.keeps).length + moved.length + (handDone ? 1 : 0);
      const back = setupsBefore(done);
      const undo = async (): Promise<AgentsBulkResult> => {
        const r: AgentsBulkResult =
          back.length > 0 ? await bulk.mutateAsync({ type: "setups", changes: back }) : { done: [], failed: [] };
        const also = async (ids: string[], run: () => Promise<readonly string[]>) => {
          if (ids.length === 0) return;
          try {
            const failed = new Set(await run());
            for (const id of ids) (failed.has(id) ? r.failed : r.done).push(id);
          } catch (e) {
            r.failed.push(...ids);
            r.error ??= e;
          }
        };
        await also(moved, async () =>
          (await api.agents.applySetup(orgId, { setup, agentIds: moved }))
            .filter((x) => x.status === "skipped")
            .map((x) => x.agentId),
        );
        if (handDone && hand)
          await also([hand.id], async () => {
            await api.agents.setBrain(orgId, hand.id, handWas);
            return [];
          });
        refetch();
        return r;
      };
      refetch();
      return {
        changed,
        missed: added.length + removed.length - changed,
        undo: back.length > 0 || moved.length > 0 || handDone ? undo : null,
      };
    } finally {
      setSaving(false);
    }
  };

  return {
    ai,
    rows,
    loading,
    /** The account or key isn't there (removed meanwhile, or an older server lists none). */
    missing: on && !hubLoading && !fetching && !ai,
    error: preview.error ?? release.error ?? agents.error ?? null,
    added,
    removed,
    saving,
    toggle: (id: string, checked: boolean) => {
      const next = new Set(rows.filter((r) => r.checked).map((r) => r.agent.id));
      if (checked) next.add(id);
      else next.delete(id);
      setPicked(next);
    },
    all: (visible: readonly WhoRow[]) => whoAll(visible),
    setAll: (visible: readonly WhoRow[], checked: boolean) => setPicked(whoSetAll(rows, visible, checked)),
    save,
  };
}

export type WhoUses = ReturnType<typeof useWhoUses>;
