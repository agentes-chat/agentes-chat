import { codingAppLabel, codingStateKeys, useOwnCodingSessions } from "@agenteschat/client";
import { type ComposerSuggestion, ProviderLogo } from "@agenteschat/ui";
import { useCallback, useDeferredValue } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";

const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
const LIMIT = 5;

/** "@" also names my own T3 Code sessions, after the people and agents. Read only once an "@" is being written, and
 * nothing at all shows for who has no T3 Code connected. */
export function useSessionSearch(draft: string) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const typed = /(?:^|\s)@([^\s@]*)$/.exec(useDeferredValue(draft))?.[1];
  const asking = typed !== undefined;
  const recent = useOwnCodingSessions(org.id, "", asking);
  const connected = recent.data?.connected === true;
  // A session that left the recent ones is still found by its words.
  const found = useOwnCodingSessions(org.id, typed ?? "", asking && connected && !!typed);
  const sessions = connected ? [...(recent.data?.sessions ?? []), ...(found.data?.sessions ?? [])] : null;
  return useCallback(
    (query: string): ComposerSuggestion[] => {
      const words = fold(query).split("-").filter(Boolean);
      const seen = new Set<string>();
      return (sessions ?? [])
        .filter((s) => {
          const hay = fold(`${s.title} ${s.project} ${s.handle}`);
          if (seen.has(s.handle) || !words.every((w) => hay.includes(w))) return false;
          seen.add(s.handle);
          return true;
        })
        .slice(0, LIMIT)
        .map((s) => ({
          key: `session:${s.connectionId}:${s.id}`,
          insert: s.handle,
          label: s.title,
          description: [s.project, t(codingStateKeys[s.state])].filter(Boolean).join(" · "),
          leading: <ProviderLogo id="t3" size="sm" />,
          group: t("coding.session.mine", { app: codingAppLabel("t3") }),
        }));
    },
    [sessions, t],
  );
}
