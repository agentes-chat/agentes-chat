import { codingAppLabel, codingStateKeys, sessionsNamed, useMentionableSessions } from "@agenteschat/client";
import { type ComposerSuggestion, ProviderLogo } from "@agenteschat/ui";
import { useCallback, useDeferredValue } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";

/** "@" also names my own T3 Code sessions, after the people and agents. Read only once an "@" is being written, and
 * nothing at all shows for who has no T3 Code connected. */
export function useSessionSearch(draft: string) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const typed = /(?:^|\s)@([^\s@]*)$/.exec(useDeferredValue(draft))?.[1];
  const sessions = useMentionableSessions(org.id, typed);
  return useCallback(
    (query: string): ComposerSuggestion[] =>
      sessionsNamed(sessions ?? [], query).map((s) => ({
        key: `session:${s.connectionId}:${s.id}`,
        insert: s.handle,
        label: s.title,
        description: [s.project, t(codingStateKeys[s.state])].filter(Boolean).join(" · "),
        leading: <ProviderLogo id="t3" size="xs" />,
        group: t("coding.session.mine", { app: codingAppLabel("t3") }),
      })),
    [sessions, t],
  );
}
