import { PAGE_FRAME } from "@agenteschat/client/lib/page-frame";
import { waitFor } from "storybook/test";
import { frameSource } from "@/components/PageFrame";

/** For a story to wait: the document says once more when the page it was handed is there. */
const SAYS_WHEN = `<script>(function (close) {
document.close = function () {
close.call(document);
addEventListener("load", function () { setTimeout(function () { parent.postMessage({ agentesFrame: "written" }, "*"); }); });
};
})(document.close);</script>`;

/**
 * The document pages are drawn in, which the catalog has no server to ask for: the same, from memory. Nothing else is
 * asked of this file by most stories, so `sideEffects` in the package's manifest names it.
 */
frameSource.src = URL.createObjectURL(
  new Blob([PAGE_FRAME.replace("</head>", `${SAYS_WHEN}</head>`)], { type: "text/html" }),
);

const written = new WeakSet<object>();
window.addEventListener("message", ({ data, source }) => {
  if (source && data?.agentesFrame === "written") written.add(source);
});
/** Waits until the frame shows the page it was handed: before that a picture shows it empty. */
export const pageDrawn = (selector: string) =>
  waitFor(
    () => {
      const at = document.querySelector<HTMLIFrameElement>(selector)?.contentWindow;
      if (!at || !written.has(at)) throw new Error(`${selector} is not drawn yet`);
    },
    { timeout: 5000 },
  );
