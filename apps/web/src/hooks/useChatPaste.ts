import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";

// WebKitGTK drops screenshots and exposes file-manager selections as strings. Ask the
// desktop's isolated paste listener only after the browser's own File path came up empty.
function nativePaste(event: ClipboardEvent, signal: AbortSignal, add: (files: File[]) => void) {
  if (!event.isTrusted || event.defaultPrevented || signal.aborted) return false;
  const data = event.clipboardData;
  const html = data?.getData("text/html");
  if (
    data?.getData("text/plain") &&
    !data.getData("text/uri-list").startsWith("file:") &&
    !/<img[\s>]/i.test(html ?? "")
  ) {
    return false;
  }
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join("");
  if (document.dispatchEvent(new CustomEvent("chat-paste", { detail: id, cancelable: true }))) return false;

  const files: File[] = [];
  let parts: Blob[] = [];
  const stop = () => {
    clearTimeout(timer);
    document.removeEventListener(id, receive);
    signal.removeEventListener("abort", stop);
  };
  const receive = (message: Event) => {
    const chunk = (message as CustomEvent<string>).detail;
    if (!chunk) {
      stop();
      if (files.length) add(files);
    } else if (chunk.startsWith("[")) {
      const [name, type] = JSON.parse(chunk);
      files.push(new File(parts, name, { type }));
      parts = [];
    } else {
      parts.push(new Blob([Uint8Array.from(atob(chunk), (c) => c.charCodeAt(0))]));
    }
  };
  const timer = setTimeout(stop, 60000);
  signal.addEventListener("abort", stop);
  document.addEventListener(id, receive);
  return true;
}

// Never deliver a late clipboard read to a different draft or after losing permission.
export function useChatPaste(draft: string | null, add: RefObject<(files: File[]) => void>) {
  const scope = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (!draft) return;
    const controller = new AbortController();
    scope.current = controller;
    return () => controller.abort();
  }, [draft]);
  return useCallback(
    (event: ClipboardEvent) =>
      !!scope.current && nativePaste(event, scope.current.signal, (files) => add.current(files)),
    [add],
  );
}
