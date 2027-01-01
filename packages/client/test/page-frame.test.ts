import { expect, test } from "bun:test";
import { PAGE_FRAME } from "../src/lib/page-frame";

/** The document's own script, run in a window of the test's: who its host is, and what it was told to write. */
function opened() {
  const script = PAGE_FRAME.slice(PAGE_FRAME.lastIndexOf("<script>") + 8, PAGE_FRAME.lastIndexOf("</script>"));
  const heard = new Map<string, (event: object) => void>();
  const written: string[] = [];
  const said: unknown[] = [];
  const parent = { postMessage: (message: unknown) => said.push(message) };
  new Function("parent", "document", "addEventListener", "removeEventListener", script)(
    parent,
    { open: () => heard.clear(), write: (html: string) => written.push(html), close: () => {} },
    (kind: string, hear: (event: object) => void) => heard.set(kind, hear),
    (kind: string) => heard.delete(kind),
  );
  const tell = (data: unknown, source: unknown = parent) =>
    heard.get("message")?.({ data, source, stopImmediatePropagation: () => {} });
  return { said, written, tell };
}

test("the frame's document writes the page its host hands it, whatever it hears before", () => {
  const { said, written, tell } = opened();
  expect(said).toEqual([{ agentesFrame: "waiting" }]);
  // A block's host tells its page the theme and everyone's state, page or not.
  tell({ theme: "dark" });
  tell({ state: { spend: 40 }, who: {} });
  tell(null);
  tell("words");
  tell({ html: "<p>not its host's</p>" }, {});
  expect(written).toEqual([]);
  tell({ html: "<p>one</p>" });
  expect(written).toEqual(["<p>one</p>"]);
});
