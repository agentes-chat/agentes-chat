import { type Agent, keys, useApi } from "@agenteschat/client";
import { canTalk, managesAgent, opensDetails, startsDm } from "@agenteschat/client/lib/audience";
import { isRightHand } from "@agenteschat/client/lib/right-hand";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { router } from "@/ui/navigation";
import { useStartCall } from "../calls/entry";
import { offersCall } from "../calls/logic";
import { useCallsAvailable } from "../calls/queries";
import type { usePins } from "../chats/pins";
import { mayCreate } from "../new/logic";
import { type ActionChoice, chooseAction } from "../settings/parts";
import { useErrorToast, useOrgId } from "../shared/hooks";
import { useSheet } from "../shared/SheetHost";
import { type AgentsChange, usePickable } from "./AgentsBulk";
import { ArchiveAgentSheet } from "./ArchiveAgentSheet";

/**
 * An agent's menu in Agentes, from the finger that holds its row, its face or its card: what I do with it (its page, a
 * call, a task for it, my favorites), and under the menu's line what changes in it, for who manages it or answers for
 * it, down to taking it out of the team. At most what a menu holds (`menuOf`).
 */
export function useAgentMenu({
  pins,
  changesOf,
  dmOf,
  page,
}: {
  pins: Pick<ReturnType<typeof usePins>, "isPinned" | "toggle">;
  /** What may change in it (`useAgentsChanges`). */
  changesOf: (picked: readonly Agent[]) => AgentsChange[];
  /** Our direct conversation with each agent, where there is one. */
  dmOf: ReadonlyMap<string, string>;
  /** Opens an agent's page. */
  page: (agentId: string) => void;
}): (agent: Agent) => void {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const sheet = useSheet();
  const failed = useErrorToast();
  const answersFor = usePickable();
  const available = useCallsAvailable();
  const { start } = useStartCall();

  const call = async (agentId: string) => {
    const known = dmOf.get(agentId);
    if (known) return start(known);
    const { channelId } = await api.dms.open(orgId, { agentId });
    void qc.invalidateQueries({ queryKey: keys.dms(orgId) });
    return start(channelId);
  };

  return (a) => {
    const mine: ActionChoice[] = [];
    if (opensDetails(a)) mine.push({ icon: "person", label: t("profile.viewProfile"), onPress: () => page(a.id) });
    // One that doesn't answer me takes no call of mine either.
    if (offersCall({ available, thread: false, dm: startsDm(org, a) && canTalk(a), voice: false }))
      mine.push({ icon: "call", label: t("call.start"), onPress: () => void call(a.id).catch(failed) });
    if (mayCreate(org, "task") && canTalk(a))
      mine.push({
        icon: "issue",
        label: t("mobile.find.action.newTask"),
        onPress: () => router.push({ pathname: "/issues/new", params: { agent: a.id } }),
      });
    // The right hand has a place of its own everywhere (ADR 0137): it is never one of the favorites.
    if (!isRightHand(a))
      mine.push({
        icon: "star",
        label: t(pins.isPinned("agents", a.id) ? "sidebarFavorites.remove" : "sidebarFavorites.add"),
        onPress: () => pins.toggle("agents", a.id),
      });

    const manages = managesAgent(a);
    const its: ActionChoice[] = answersFor(a)
      ? changesOf([a])
          .filter(({ key }) => key === "ai" || manages)
          .map(({ icon, label, onPress }) => ({ icon, label, onPress }))
      : [];
    if (manages && !isRightHand(a))
      its.push({
        icon: "archive",
        label: t("contextMenu.archiveAgent"),
        onPress: () => sheet.open(<ArchiveAgentSheet agent={a} onDone={() => sheet.close()} />),
      });

    const [first, ...rest] = its;
    const choices = [...mine, ...(first ? [{ ...first, starts: true }, ...rest] : [])];
    if (choices.length > 0) chooseAction(a.name, choices, t("common.cancel"));
  };
}
