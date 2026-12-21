import type { Agent, AiHub } from "@agenteschat/client";
import { useAiHub, useAiStatus, useModels, useWhoUses } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { firstName } from "@agenteschat/client/lib/format";
import { aiStateOf } from "@agenteschat/client/lib/no-ai";
import { autoMakerOf } from "@agenteschat/client/lib/providers";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { type AiSource, agentAi, type WhoRow, type WhoStart, whoLine, whoName } from "@agenteschat/client/lib/who-uses";
import { Checkbox, Locked, SearchField, SettingNote } from "@agenteschat/ui";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import { useUndoToast } from "../team/bulk-toast";
import "./ai-choice.css";

/** From this many agents the list has a search. */
const SEARCH_FROM = 9;

/** What each agent thinks with, by name ("Claude · Trabalho", "Sem IA"), for every list that says it. */
export function useAgentAi() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { hub } = useAiHub(org.id);
  const status = useAiStatus(org.id);
  const models = useModels();
  return (agent: Agent, from: AiHub | null = hub) =>
    agentAi(t, from, agent, {
      idle: aiStateOf(status.data, agent.id) === "no_ai",
      modelLabel: models.data?.models.find((m) => m.id === agent.model)?.label,
      maker: autoMakerOf(status.data, agent.id),
    });
}

/**
 * "Quem usa esta IA?" on the web: the shared list (`useWhoUses`) with this screen's toasts. `finish` saves and says how
 * it went with one Desfazer; false: it failed, which it said.
 */
export function useWhoList(source: AiSource | null, start: WhoStart = "none") {
  const { t } = useTranslation();
  const { org } = useOrg();
  const who = useWhoUses(org.id, source, { start });
  const toast = useToast();
  const undoToast = useUndoToast();
  const name = who.ai ? whoName(t, who.ai).inline : "";
  const count = who.added.length + who.removed.length;
  const finish = async () => {
    const { removed } = who;
    try {
      const r = await who.save();
      if (r.changed > 0)
        undoToast(
          removed.length > 0
            ? t("aiHub.detail.agentsSaved", { count: r.changed })
            : t("agentPage.work.brain.copy.done", { count: r.changed, setup: name }),
          r.undo,
        );
      if (r.missed > 0) toast.show(t("agentPage.work.brain.copy.missed", { count: r.missed }), "error");
      return true;
    } catch (e) {
      toast.show(errorText(t, e), "error");
      return false;
    }
  };
  return { ...who, name, count, finish };
}

export type WhoListState = ReturnType<typeof useWhoList>;

/** The primary button's words: how many it goes to, or how many changes it saves. */
export function whoAction(t: TFunction, who: WhoListState): string {
  if (who.count === 0) return t("common.save");
  return who.removed.length > 0
    ? t("aiHub.detail.saveChanges", { count: who.count })
    : t("agentPage.work.brain.copy.use", { count: who.added.length });
}

/** "Selecionar todos" over a list with a check per agent: its own check and how many of those it reaches are checked. */
export function SelectAllRow({
  id,
  count,
  total,
  disabled = false,
  onChange,
}: {
  id: string;
  count: number;
  total: number;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  const checked = count === total ? true : count > 0 ? "indeterminate" : false;
  return (
    <label htmlFor={id} className="scope-row who-list__all" data-off={disabled || undefined}>
      <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={() => onChange(checked !== true)} />
      <span className="scope-row__text">{t("aiFlow.selectAll")}</span>
      <span className="who-list__count">{t("aiFlow.of", { count, total })}</span>
    </label>
  );
}

/**
 * The agents with a check each, "Selecionar todos" over them with how many are checked: those that use the AI first,
 * then those that can, then those that can't, dimmed with why. Under each name what it thinks with now, or where it
 * goes once unchecked. `uses`: an agent's line while it stays on it (its part of the account's week).
 */
export function WhoList({ who, uses }: { who: WhoListState; uses?: (agentId: string) => string | undefined }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const aiOf = useAgentAi();
  const [q, setQ] = useState("");
  if (who.loading)
    return (
      <div className="who-list" aria-busy>
        <LoadingLine width={220} />
      </div>
    );
  if (who.error) return <SettingNote icon="alert">{errorText(t, who.error)}</SettingNote>;
  if (who.rows.length === 0) return <p className="plan-empty">{t("aiFlow.noAgents")}</p>;
  const query = q.trim().toLowerCase();
  const shown = who.rows.filter((r) => !query || r.agent.name.toLowerCase().includes(query));
  const all = who.all(shown);
  const line = (r: WhoRow) => {
    const a = r.agent;
    if (isRightHand(a) && !r.on && !r.fixed) return t(who.ai && "key" in who.ai ? "aiFlow.onKey" : "aiFlow.onlyYou");
    const owner = a.ownerUserId ? dir.memberById.get(a.ownerUserId)?.name : undefined;
    return whoLine(t, r, {
      now: aiOf(a).none ? t("aiFlow.none") : t("agentPage.work.brain.copy.now", { brain: aiOf(a).text }),
      owner: owner ? firstName(owner) : undefined,
      uses: uses?.(a.id),
    });
  };
  return (
    <Locked when={who.saving}>
      <div className="who-list">
        {who.rows.length >= SEARCH_FROM && (
          <SearchField
            size="sm"
            aria-label={t("agentPage.work.brain.copy.search")}
            placeholder={t("agentPage.work.brain.copy.search")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        )}
        {shown.length === 0 ? (
          <p className="plan-empty">{t("agentPage.work.brain.copy.noMatch", { q })}</p>
        ) : (
          <div className="who-list__rows">
            {all.total > 1 && (
              <SelectAllRow
                id="who-all"
                count={all.count}
                total={all.total}
                disabled={!all.free}
                onChange={(on) => who.setAll(shown, on)}
              />
            )}
            {shown.map((r) => {
              const id = `who-${r.agent.id}`;
              return (
                <label key={r.agent.id} htmlFor={id} className="scope-row" data-off={r.fixed || undefined}>
                  <Checkbox
                    id={id}
                    checked={r.checked}
                    disabled={r.fixed}
                    onCheckedChange={(on) => who.toggle(r.agent.id, on === true)}
                  />
                  <AgentAvatar agentId={r.agent.id} name={r.agent.name} size="sm" />
                  <span className="scope-row__text">
                    <span>{r.agent.name}</span>
                    <span className="small muted">{line(r)}</span>
                  </span>
                </label>
              );
            })}
          </div>
        )}
      </div>
    </Locked>
  );
}
