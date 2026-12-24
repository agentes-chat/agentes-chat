import { codingStateKeys, sessionsNamed, useMentionableSessions } from "@agenteschat/client";
import type { ComposerSuggestion } from "@agenteschat/ui";
import { useCallback, useDeferredValue } from "react";
import { useTranslation } from "react-i18next";
import { SessionLogo } from "@/components/code/SessionLogo";
import { useOrg } from "@/components/org-context";

/** "@" also names my own sessions in the apps I connected, after the people and agents. Read only once an "@" is being
 * written, and nothing at all shows for who connected none that has them. */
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
        leading: <SessionLogo app={s.app} />,
        group: t("coding.session.mine", { app: s.app.name }),
      })),
    [sessions, t],
  );
}
