import type { Agent } from "@agenteschat/client";
import { useAgents } from "@agenteschat/client";
import type { Level } from "@agenteschat/client/lib/access-levels";
import { checkedLevel, levelChoices, whoCanUseText } from "@agenteschat/client/lib/connector-use";
import { likeliestFirst } from "@agenteschat/client/lib/which-agent";
import { Button, DialogBody, DialogFooter, Locked } from "@agenteschat/ui";
import { useMutation } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LevelMenu, WhoChecks, type WhoShown } from "@/components/ConnectorDialog";
import { useConnectHere } from "@/components/connect-here";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/** An agent picked as something connects, with its level. */
export interface AgentPick {
  agent: Agent;
  level: Level;
}

/**
 * How connecting a mailbox or a database ends: which agent uses it, the likeliest one checked and listed first
 * (`likeliestFirst`), at the most it may have there. "Pronto" gives it to the ones checked; "Ninguém por enquanto" ends
 * with nobody, and so does a person with no agent to give it to. What each may read and do is changed after, from the
 * notice's "Ajustar" (`useConnectedNotice`).
 */
export function WhichAgent({
  mayGive,
  has,
  levels,
  line,
  under,
  give,
  leave,
  onEnd,
}: {
  mayGive: (agent: Agent) => boolean;
  /** The agents that have another of its kind; undefined while that is read. */
  has: ReadonlySet<string> | undefined;
  levels: readonly Level[];
  /** Under an agent's name in place of its role. */
  line?: (agent: Agent) => string | null;
  /** In sight under the list, whatever its length: what starts with the agents picked. */
  under?: (picked: Agent[], list: Agent[]) => ReactNode;
  give: (agentId: string, level: Level) => Promise<unknown>;
  /** What the dialog's × does here: the same as "Ninguém por enquanto", and nothing while it saves. */
  leave: RefObject<() => void>;
  /** `total`: how many agents the workspace has. */
  onEnd: (picks: AgentPick[], total: number) => void;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const forAgent = useConnectHere().agentId;
  const agents = useAgents(org.id);
  const list = useMemo(
    () => (has ? likeliestFirst((agents.data ?? []).filter(mayGive), { forAgent, has, me: me.user.id }) : []),
    [agents.data, mayGive, forAgent, has, me.user.id],
  );
  const total = agents.data?.length ?? 0;
  const [picked, setPicked] = useState<Record<string, Level> | null>(null);
  const top = checkedLevel(levels, "none") as Level;
  const now = picked ?? (list[0] ? { [list[0].id]: top } : {});
  const level = (id: string): Level => now[id] ?? "none";
  const set = (ids: readonly string[], to: (id: string) => Level) =>
    setPicked({ ...now, ...Object.fromEntries(ids.map((id) => [id, to(id)])) });
  const picks = list.flatMap((agent) => (level(agent.id) === "none" ? [] : [{ agent, level: level(agent.id) }]));
  // The ones that already have it when a later one is refused: leaving then says so.
  const given = useRef<AgentPick[]>([]);
  const saving = useMutation({
    mutationFn: async () => {
      given.current = [];
      for (const p of picks) {
        await give(p.agent.id, p.level);
        given.current.push(p);
      }
    },
    onSuccess: () => onEnd(picks, total),
  });
  leave.current = () => !saving.isPending && onEnd(given.current, total);
  const loaded = agents.isSuccess && has !== undefined;
  const nobodyToAsk = loaded && list.length === 0;
  const end = useRef(onEnd);
  end.current = onEnd;
  useEffect(() => {
    if (nobodyToAsk) end.current([], total);
  }, [nobodyToAsk, total]);
  const choices = levelChoices(levels);
  const menu = (label: string, value: Level | null, onChange: (level: Level) => void) =>
    choices.length > 0 ? (
      <LevelMenu label={label} value={value} choices={choices} busy={saving.isPending} onChange={onChange} />
    ) : null;
  const who: WhoShown = {
    list,
    loaded,
    level,
    levels: [...levels],
    busy: saving.isPending,
    save: async () => {},
    check: (ids, on) => set(ids, (id) => (on ? (checkedLevel(levels, level(id)) as Level) : "none")),
    line: (a) => line?.(a) ?? (a.role || null),
    tail: (a) =>
      level(a.id) === "none"
        ? null
        : menu(t("connectorUse.who.levelOf", { name: a.name }), level(a.id), (to) => set([a.id], () => to)),
    allTail: () => null,
  };
  return (
    <>
      {agents.isError && !agents.data ? (
        <DialogBody>
          <ErrorState error={agents.error} onRetry={() => void agents.refetch()} />
        </DialogBody>
      ) : loaded ? (
        <>
          <WhoChecks who={who} />
          <Locked when={saving.isPending}>
            {under?.(
              picks.map((p) => p.agent),
              list,
            )}
          </Locked>
        </>
      ) : (
        <DialogBody>
          <LoadingList count={3} />
        </DialogBody>
      )}
      <DialogFooter bar note={loaded ? t("connectorUse.who.picked", { count: picks.length }) : undefined}>
        <Button disabled={saving.isPending} onClick={() => leave.current()}>
          {t("connectFlow.done.nobodyYet")}
        </Button>
        <Button
          variant="primary"
          disabled={picks.length === 0 || saving.isPending}
          loading={saving.isPending}
          onClick={() => saving.mutate()}
        >
          {t("connectFlow.done.ok")}
        </Button>
      </DialogFooter>
    </>
  );
}

/** The one notice a mailbox or a database connects with: who can use it, and "Ajustar", which opens all of it. */
export function useConnectedNotice() {
  const { t } = useTranslation();
  const toast = useToast();
  return (name: string, picks: readonly AgentPick[], total: number, onAdjust: () => void) =>
    toast.show(
      t("connectors.connectedToast", { name }),
      "success",
      { label: t("connectorUse.adjust"), run: onAdjust },
      picks.length === 0
        ? t("connectFlow.done.nobody")
        : whoCanUseText(t, { names: picks.map((p) => p.agent.name), total }),
    );
}
