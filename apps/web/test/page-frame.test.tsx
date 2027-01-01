import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { useRef } from "react";
import { I18nextProvider } from "react-i18next";
import { PageFrame } from "@/components/PageFrame";
import { loadI18n } from "@/i18n";

afterEach(cleanup);
const i18n = await loadI18n("en");
const screen = () => within(document.body);

function Page({ page }: { page: string | null }) {
  const ref = useRef<HTMLIFrameElement>(null);
  return (
    <I18nextProvider i18n={i18n}>
      <PageFrame ref={ref} page={page} title="A page" />
    </I18nextProvider>
  );
}
const pause = (ms: number) => act(() => new Promise((done) => setTimeout(done, ms)));
/** The frame on screen, with a window of the test's own: `got` is what it is handed. */
function frameOf() {
  const at = screen().getByTitle<HTMLIFrameElement>("A page");
  const got: unknown[] = [];
  const own = { postMessage: (message: unknown) => got.push(message) };
  Object.defineProperty(at, "contentWindow", { value: own, configurable: true });
  const waits = (source: unknown = own, agentesFrame = "waiting") =>
    act(async () => {
      const data = { agentesFrame };
      window.dispatchEvent(new MessageEvent("message", { data, source: source as never }));
    });
  return { at, got, waits };
}

describe("a page in the sealed frame", () => {
  test("is handed to its own frame alone, once that says it is there", async () => {
    render(<Page page="<p>one</p>" />);
    const { at, got, waits } = frameOf();
    // The seal is in the server's answer: never a document this window made.
    expect(at.getAttribute("src")).toBe("/api/page-frame");
    expect(at.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    expect(at.hasAttribute("srcdoc")).toBe(false);
    const other: unknown[] = [];
    await waits({ postMessage: (message: unknown) => other.push(message) });
    expect([got, other]).toEqual([[], []]);
    await waits();
    expect(got).toEqual([{ html: "<p>one</p>" }]);
  });

  test("still being made, it is handed as soon as it is there, in the frame that waits for it", async () => {
    const { rerender } = render(<Page page={null} />);
    const { at, got, waits } = frameOf();
    await waits();
    expect(got).toEqual([]);
    rerender(<Page page="<p>one</p>" />);
    expect(got).toEqual([{ html: "<p>one</p>" }]);
    expect(screen().getByTitle<HTMLIFrameElement>("A page")).toBe(at);
  });

  test("another page is another frame", async () => {
    const { rerender } = render(<Page page="<p>one</p>" />);
    const first = frameOf();
    await first.waits();
    rerender(<Page page="<p>two</p>" />);
    const second = frameOf();
    expect(second.at).not.toBe(first.at);
    await second.waits();
    expect(first.got).toEqual([{ html: "<p>one</p>" }]);
    expect(second.got).toEqual([{ html: "<p>two</p>" }]);
  });

  /** As Chrome tells it: what a page asks for itself never comes, and something else loads in its place. */
  const goes = async ({ at, waits }: ReturnType<typeof frameOf>) => {
    await waits(undefined, "leaving");
    await act(async () => fireEvent.load(at));
  };
  test("one that loads itself again is drawn anew, and one that goes as it is drawn is not", async () => {
    render(<Page page="<p>one</p>" />);
    const first = frameOf();
    await first.waits();
    await pause(1_100);
    await goes(first);
    const second = frameOf();
    expect(second.at).not.toBe(first.at);
    await second.waits();
    expect(second.got).toEqual([{ html: "<p>one</p>" }]);
    await goes(second);
    expect(screen().queryByTitle("A page")).toBeNull();
    expect(screen().getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  test("where the server has no such document, it says so and tries again", async () => {
    render(<Page page="<p>one</p>" />);
    // What came is no document of ours: it never says it is there.
    await act(async () => fireEvent.load(screen().getByTitle("A page")));
    await pause(1_100);
    expect(screen().queryByTitle("A page")).toBeNull();
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Try again" })));
    const { at, got, waits } = frameOf();
    await waits();
    expect(got).toEqual([{ html: "<p>one</p>" }]);
    await act(async () => fireEvent.load(at));
    await pause(1_100);
    expect(screen().getByTitle<HTMLIFrameElement>("A page")).toBe(at);
  });
});
