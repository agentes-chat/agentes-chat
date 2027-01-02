import type { Message } from "@agenteschat/client";
import { type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useApi } from "@/api/context";
import { useOrg } from "@/components/org-context";
import type { DraftStore } from "@/hooks/useComposerDraft";
import { STORAGE_KEYS, storage } from "@/lib/storage";

const changes = new Set<() => void>();
function subscribe(fn: () => void) {
  changes.add(fn);
  window.addEventListener("storage", fn);
  return () => {
    changes.delete(fn);
    window.removeEventListener("storage", fn);
  };
}

export function useNextMessageSetting() {
  const { org, me } = useOrg();
  const key = `${STORAGE_KEYS.nextMessage}.${org.id}.${me.user.id}`;
  const enabled = useSyncExternalStore(subscribe, () => storage.get(key) === "on");
  return {
    enabled,
    setEnabled(on: boolean) {
      if (on) storage.set(key, "on");
      else storage.remove(key);
      for (const fn of changes) fn();
    },
  };
}

/** Only the focused composer asks. A page kept behind another page must never spend a request. */
export function useNextMessage(
  field: RefObject<HTMLTextAreaElement | null>,
  draft: DraftStore,
  channelId: string,
  threadId: string | undefined,
  rows: readonly Message[] | undefined,
) {
  const { enabled } = useNextMessageSetting();
  const { org, me } = useOrg();
  const api = useApi();
  const last = rows?.at(-1);
  const previous = rows?.at(-2);
  const after =
    enabled &&
    last?.author.type === "agent" &&
    last.body.trim() &&
    !last.meta?.notice &&
    !last.meta?.confidential &&
    !last.meta?.sayNow &&
    previous?.author.type === "person" &&
    previous.author.id === me.user.id &&
    !previous.meta?.confidential
      ? last.id
      : undefined;
  const [hint, setHint] = useState<{ id: string; text: string } | null>(null);
  const asked = useRef<string | null>(null);
  useEffect(() => {
    setHint(null);
    const el = field.current;
    if (!after || !el || draft.get() || asked.current === after) return;
    let stale = false;
    const ask = () => {
      if (
        stale ||
        asked.current === after ||
        document.activeElement !== el ||
        document.hidden ||
        el.disabled ||
        draft.get()
      )
        return;
      asked.current = after;
      void api.chat
        .nextMessage(org.id, channelId, after, threadId)
        .then(({ text }) => {
          if (text && !stale && !draft.get()) setHint({ id: after, text });
        })
        .catch(() => {
          /* Optional hints never interrupt writing. */
        });
    };
    const stop = draft.subscribe(() => {
      if (draft.get()) {
        stale = true;
        setHint(null);
      }
    });
    el.addEventListener("focus", ask);
    document.addEventListener("visibilitychange", ask);
    queueMicrotask(ask);
    return () => {
      stale = true;
      stop();
      el.removeEventListener("focus", ask);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [after, api, channelId, draft, field, org.id, threadId]);
  return hint && hint.id === after ? { text: hint.text, dismiss: () => setHint(null) } : undefined;
}
