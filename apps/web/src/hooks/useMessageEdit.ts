import { type Message, useEditMessage } from "@agenteschat/client";
import { type RefObject, useEffect, useRef, useState } from "react";
import { type DraftStore, draftStore } from "./useComposerDraft";

/**
 * A message of mine in the composer, to change its words. Its text is a draft of its own: what I was writing waits
 * untouched and is in the box again once this ends (`stop`), with the focus either way.
 */
export function useMessageEdit(orgId: string, composer: RefObject<HTMLTextAreaElement | null>) {
  const edit = useEditMessage(orgId);
  const [editing, setEditing] = useState<{ message: Message; draft: DraftStore } | null>(null);
  const was = useRef(editing);
  useEffect(() => {
    if (was.current === editing) return;
    was.current = editing;
    const box = composer.current;
    if (!box) return;
    box.focus({ preventScroll: true });
    box.setSelectionRange(box.value.length, box.value.length);
  }, [editing, composer]);
  return {
    message: editing?.message ?? null,
    draft: editing?.draft ?? null,
    saving: edit.isPending,
    start: (message: Message) => setEditing({ message, draft: draftStore(message.body) }),
    stop: () => setEditing(null),
    save: (body: string, onSaved: (message: Message) => void) => {
      if (!editing) return;
      if (body === editing.message.body.trim()) return setEditing(null);
      edit.mutate(
        { messageId: editing.message.id, body },
        {
          onSuccess: (message) => {
            onSaved(message);
            setEditing((now) => (now === editing ? null : now));
          },
          onSettled: () => composer.current?.focus({ preventScroll: true }),
        },
      );
    },
  };
}
