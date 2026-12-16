import { githubRef } from "@agenteschat/live/github";
import { useCallback, useMemo, useState } from "react";
import { previewLinks } from "./preview-links";

/** Drafts stay local. Only exact URLs already present in the final message may be suppressed. */
export function draftReferences(body: string) {
  return previewLinks(body, [], true).flatMap((url) => {
    const ref = githubRef(url);
    return ref ? [ref] : [];
  });
}

export function useGithubDraft(scope: string) {
  const [draft, set] = useState<{ scope: string; links: ReturnType<typeof draftReferences>; removed: string[] }>({
    scope,
    links: [],
    removed: [],
  });
  const update = useCallback(
    (text: string) => {
      const links = draftReferences(text);
      set((previous) => {
        if (
          previous.scope === scope &&
          previous.links.length === links.length &&
          links.every((link, i) => link.url === previous.links[i]?.url)
        )
          return previous;
        return {
          scope,
          links,
          removed:
            previous.scope === scope ? previous.removed.filter((url) => links.some((link) => link.url === url)) : [],
        };
      });
    },
    [scope],
  );
  const remove = useCallback(
    (url: string) => set((prev) => ({ ...prev, removed: [...new Set([...prev.removed, url])] })),
    [],
  );
  const visible = useMemo(
    () => (draft.scope === scope ? draft.links.filter((link) => !draft.removed.includes(link.url)).slice(0, 3) : []),
    [draft, scope],
  );
  function take(text: string) {
    const removed = draft.scope === scope ? draft.removed.filter((url) => text.includes(url)) : [];
    update("");
    return removed.length ? { suppressedPreviews: removed } : {};
  }
  return { visible, update, remove, take };
}
