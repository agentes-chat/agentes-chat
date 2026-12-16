// Runs only in WebKit's isolated world. The site can claim a live, trusted paste once.
// The native message handler and the per-document reply callbacks are invisible to it.
(() => {
  const requests = new Map();
  globalThis.receivePaste = (id, chunk) => requests.get(id)?.(chunk);
  window.addEventListener(
    "paste",
    (paste) => {
      if (!paste.isTrusted || !document.hasFocus()) return;
      const claim = (event) => {
        if (!paste.eventPhase || paste.defaultPrevented || !/^[a-f0-9]{32}$/.test(event.detail)) return;
        event.preventDefault();
        document.removeEventListener("chat-paste", claim);
        const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
        const timeout = setTimeout(() => requests.delete(id), 60000);
        requests.set(id, (chunk) => {
          document.dispatchEvent(new CustomEvent(event.detail, { detail: chunk }));
          if (!chunk) {
            clearTimeout(timeout);
            requests.delete(id);
          }
        });
        window.webkit.messageHandlers.chatPaste.postMessage(id);
      };
      document.addEventListener("chat-paste", claim);
      setTimeout(() => document.removeEventListener("chat-paste", claim));
    },
    true,
  );
})();
