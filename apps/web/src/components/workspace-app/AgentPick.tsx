import { type Agent, useAgents } from "@agenteschat/client";
import { WORK_LEVELS, workerChoices } from "@agenteschat/client/lib/workspace-app-agents";
import type { AgentPiece, useReachTicks } from "@agenteschat/client/lib/workspace-app-reach";
import { Button, SearchSelect, Select } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";

/** Agents to pick one of, each by its face, name and handle. */
export const agentOptions = (agents: readonly Pick<Agent, "id" | "name" | "handle">[]) =>
  agents.map(({ id, name, handle }) => ({
    value: id,
    label: name,
    leading: <AgentAvatar agentId={id} name={name} size="xs" />,
    description: `@${handle}`,
  }));

/** Which agent an app gives work to and how far that may go (ADR 0409 §12), picked by whoever approves it. */
export function AgentPick({
  piece,
  hand,
  pressed,
}: {
  piece: AgentPiece;
  hand: ReturnType<typeof useReachTicks>;
  /** How many times its box was pressed with nothing picked: each opens the list. */
  pressed: number;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const agents = useAgents(org.id);
  const pick = t("workspaceApps.reach.pickAgent");
  const search = t("agentPicker.search");
  const picked = hand.pickOf(piece);
  const level = hand.levelOf(piece);
  if (agents.isLoadingError)
    return (
      <Button size="sm" onClick={() => void agents.refetch()}>
        {t("common.retry")}
      </Button>
    );
  return (
    <>
      <div className="wa-reach__picks">
        <SearchSelect
          key={pressed}
          defaultOpen={pressed > 0}
          disabled={agents.isPending}
          size="sm"
          className="wa-reach__place"
          aria-label={`${pick}: ${piece.label}`}
          value={picked}
          placeholder={pick}
          labels={{ search, searchPlaceholder: search, list: pick }}
          options={agentOptions(workerChoices(agents.data ?? []))}
          onValueChange={(agent) => hand.pick(piece.id, agent)}
        />
        <Select
          size="sm"
          aria-label={`${t("workspaceApps.work.level")}: ${piece.label}`}
          value={level}
          disabled={!picked}
          options={WORK_LEVELS.map((value) => ({ value, label: t(`workspaceApps.work.${value}`) }))}
          onValueChange={(value) => hand.setLevel(piece.id, value)}
        />
      </div>
      {level === "act" && <p className="wa-reach__note">{t("workspaceApps.work.actLine")}</p>}
    </>
  );
}
