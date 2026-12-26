import { describe, expect, spyOn, test } from "bun:test";
import { deleteBlocks, readDocument, setDocumentSource, writeDocument } from "@agenteschat/live/document";
import type * as Y from "yjs";
import { act, fireEvent } from "../../../../packages/ui/node_modules/@testing-library/react";
import { fakeLiveOf } from "../../../web/test/fake-api";
import { caretsStay, drawnOn, JOAO, me, open, p, saved, writes } from "../document";
import { caughtUp, hand } from "../live";
import { animate, given, places } from "../native";
import {
  ADA_ID,
  asked,
  controls,
  field,
  on,
  phone,
  press,
  seedState,
  settle,
  tell,
  toPress,
  type,
  words,
} from "../render";

const { caretOf } = await import("../../src/features/live-files/document/blocks");
const { wordsOf } = await import("../../src/features/live-files/document/edits");
const { revealOnOpen } = await import("../../src/features/live-files/talk/store");

caretsStay();

describe("writing", () => {
  test("a tap on words writes in them, Return goes on under them, and leaving gives the page back", async () => {
    const page = await open([p("a", "Buy flour"), p("b", "Call Ana")]);
    await press("Buy flour");
    expect(hand.shown).toBe("Buy flour|");
    await hand.type(" now");
    await hand.return();
    await hand.type("Then sugar");
    await caughtUp();
    expect(saved(page)).toBe("Buy flour now\n\nThen sugar\n\nCall Ana");
    expect(me(page)?.mode).toBe("editing");
    await press("Done");
    expect(controls()).toContain("Then sugar");
    expect(controls()).toContain("Ask Ada for a change");
    await caughtUp();
    expect(me(page)?.mode).toBe("viewing");
  });

  test("the caret goes to the word under the finger", async () => {
    await open([p("a", "Buy flour and sugar")]);
    const row = toPress("Buy flour and sugar");
    await drawnOn(row, "Buy flour ", "and sugar");
    // Their second line is under the finger, which comes down at the window's corner.
    for (const el of row.querySelectorAll("*")) places.set(el, () => [-40, 52]);
    await press(row);
    expect(hand.shown).toBe("Buy flour |and sugar");
  });

  test("a caret told late, as it stood before someone else's words came in, stays among its own", async () => {
    const page = await open([p("a", "Buy flour")]);
    await press("Buy flour");
    await hand.choose(3);
    writes(page, "a", 0, "Please ");
    await caughtUp();
    const nativeEvent = { selection: { start: 3, end: 3 }, text: "Buy flour" };
    const here = document.activeElement;
    await act(async () => here && given.get(here)?.onSelectionChange({ nativeEvent }));
    writes(page, "a", 0, "Ana, ");
    await caughtUp();
    expect(hand.shown).toBe("Ana, Please Buy| flour");
  });

  test("a link goes on the word at the caret, and the keyboard comes back to the words", async () => {
    const page = await open([p("a", "Buy flour")]);
    await press("Buy flour");
    await press("Add a link");
    const address = () => field("Add a link");
    expect(document.activeElement).toBe(address());
    const say = async (text: string) => {
      await act(async () => void fireEvent.change(address(), { target: { value: text } }));
      await press("Add the link");
    };
    await say("not an address");
    expect(words()).toContain("That address can't be a link");
    expect(document.activeElement).toBe(address());
    await say("example.com");
    expect(hand.shown).toBe("Buy flour|");
    await caughtUp();
    expect(saved(page)).toBe("Buy [flour](https://example.com)");
    // Pressed on a link it takes it off.
    await press("Add a link");
    await caughtUp();
    expect(saved(page)).toBe("Buy flour");
    await press("Add a link");
    await press("Cancel");
    expect(hand.shown).toBe("Buy flour|");
    expect(saved(page)).toBe("Buy flour");
  });

  test("code keeps its lines, and takes no marks", async () => {
    const page = await open([{ type: "code_block", id: "a", text: "let a" }]);
    await press("let a");
    expect(controls()).toEqual(expect.arrayContaining(["Bold (off)", "Italic (off)", "Add a link (off)"]));
    await hand.return();
    await hand.type("let b");
    await caughtUp();
    expect(readDocument(page.doc())).toMatchObject([{ type: "code_block", text: "let a\nlet b" }]);
  });

  test("the agent's face in the glass asks about the words chosen", async () => {
    const state = seedState();
    const conversation = {
      channelId: "talk",
      rootId: "root",
      count: 0,
      lastAt: null,
      participants: [],
      working: false,
    };
    const page = await open([p("a", "Buy flour")], { state, file: { conversation } });
    await press("Buy flour");
    await hand.choose(4, 9);
    await press("Ask Ada for a change");
    await type("Ask Ada for a change", "Make it organic");
    await press("Send");
    const [, , sent] = asked(state, "chat.post")[0] ?? [];
    expect(sent).toMatchObject({
      body: "@ada Make it organic",
      liveRef: { artifactId: page.id, selection: { block: "a", text: "flour" } },
    });
  });

  test("a finger under the words goes on after them, and what it opened goes again when nothing comes of it", async () => {
    const page = await open([p("a", "Buy flour")]);
    await press("Add a paragraph");
    expect(hand.shown).toBe("|");
    await press("Done");
    await caughtUp();
    expect(saved(page)).toBe("Buy flour");
    await press("Add a paragraph");
    await hand.type("Then sugar");
    await press("Done");
    await caughtUp();
    expect(saved(page)).toBe("Buy flour\n\nThen sugar");
  });
});

describe("with others in it", () => {
  test("the words I am in going, or the document turning read-only, ends the writing", async () => {
    const page = await open([p("a", "Buy flour"), p("b", "Call Ana"), p("c", "Pay rent")]);
    await press("Buy flour");
    page.server.edit(page.id, (doc: Y.Doc) => void deleteBlocks(doc, "a", undefined, null));
    await caughtUp();
    expect(controls()).toContain("Ask Ada for a change");
    await press("Call Ana");
    expect(hand.shown).toBe("Call Ana|");
    page.server.setMode(page.id, "view");
    await caughtUp();
    expect(controls()).toEqual(["Share", "More options", "Ask Ada"]);
    expect(words()).toContain("Read-only");
    // Free to change again, the page waits for a finger.
    page.server.setMode(page.id, "edit");
    await caughtUp();
    expect(controls()).toContain("Call Ana");
  });

  test("everyone else is named where they are", async () => {
    const page = await open([p("a", "Buy flour"), p("b", "Call Ana")]);
    const at = wordsOf(page.doc(), "a");
    await page.here(JOAO, { mode: "editing", cursorPm: at ? caretOf(at, { start: 3, end: 3 }) : null });
    await page.here({ kind: "agent", id: ADA_ID }, { mode: "editing", sel: { document: ["b"] } });
    await drawnOn(document.body, "Buy flour");
    expect(toPress(/Buy flour/).textContent).toContain("João");
    expect(toPress(/Call Ana/).textContent).toContain("Ada");
    // Written in, the words keep theirs.
    await press(/Buy flour/);
    await drawnOn(document.body, "Buy flour");
    expect(document.body.textContent).toContain("João");
    await page.here(JOAO, null);
    expect(document.body.textContent).not.toContain("João");
  });
});

describe("a block held", () => {
  test("offers what can be done with it, and does it", async () => {
    const page = await open([p("a", "Buy flour"), p("b", "Call Ana")]);
    const held = async (pick: string) => {
      await press("Buy flour", { hold: 500 });
      expect(controls()).toEqual(["Ask Ada for a change", "Edit the text", "Copy text", "Delete"]);
      await press(pick);
    };
    await held("Copy text");
    expect(phone.copied).toEqual(["Buy flour"]);
    await held("Edit the text");
    expect(hand.shown).toBe("Buy flour|");
    await press("Done");
    await held("Ask Ada for a change");
    expect(document.activeElement).toBe(field("Ask Ada for a change"));
    expect(words()).toContain("About the selected text");
    await act(async () => (document.activeElement as HTMLElement).blur());
    await held("Delete");
    await caughtUp();
    expect(saved(page)).toBe("Call Ana");
  });

  test("offers who only reads it no change, and a tap of theirs does nothing", async () => {
    await open([p("a", "Buy flour")], { mode: "view" });
    expect(controls()).toEqual(["Share", "More options", "Ask Ada"]);
    await press(on().getByText("Buy flour"));
    expect(document.activeElement).toBe(document.body);
    await press(on().getByText("Buy flour"), { hold: 500 });
    expect(controls()).toEqual(["Ask Ada", "Copy text"]);
  });

  test("a table opens whole on a tap, and is copied as one", async () => {
    const cell = (text: string) => ({ blocks: [p("", text) as never] });
    await open([
      p("a", "Prices"),
      {
        type: "table",
        id: "t",
        header: true,
        rows: [
          [cell("Item"), cell("Cost")],
          [cell("Flour"), cell("4")],
        ],
      },
    ]);
    await press("Table, 1 row");
    expect(phone.opened).toEqual(["/table"]);
    await press("Table, 1 row", { hold: 500 });
    await press("Copy the table");
    expect(phone.copied).toEqual(["Item\tCost\nFlour\t4"]);
  });
});

describe("opening", () => {
  const many = Array.from({ length: 120 }, (_, i) => p(`b${i}`, `Line ${i}.`));

  const scroller = () => {
    const el = [...document.querySelectorAll("div")].find((one) => given.get(one)?.onContentSizeChange);
    if (!el) throw new Error("nothing scrolls");
    return el;
  };

  test("a long document comes as it is read", async () => {
    await open(many);
    const tall = async (height: number) => {
      await act(async () => {
        const hears = given.get(scroller());
        hears?.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 800 } } });
        hears?.onContentSizeChange(390, height);
        animate();
      });
      await settle();
    };
    const drawn = () => Number(words().match(/Line (\d+)\.(?!.*Line)/)?.[1]);
    await tall(5000);
    expect(drawn()).toBe(13);
    // Its end came near, and the page is still sliding in.
    await tall(900);
    expect(drawn()).toBe(13);
    await caughtUp(1000);
    expect(drawn()).toBe(53);
    await tall(4000);
    expect(drawn()).toBe(53);
    await tall(1000);
    await tall(1100);
    expect(drawn()).toBe(119);
  });

  test("a message about a part of it brings that part, once the page is still", async () => {
    const at = spyOn(places, "get").mockImplementation((el) =>
      el.textContent === "Line 80." ? () => [6000, 26] : undefined,
    );
    const went = spyOn(HTMLElement.prototype, "scrollTo");
    const { id } = await open(many);
    await tell(() => revealOnOpen(id, { kind: "document", block: "b80" } as never, "m"));
    expect(words()).not.toContain("Line 80.");
    await caughtUp(1000);
    expect(words()).toContain("Line 80.");
    expect(went.mock.calls.map(([to]) => to)).toEqual([{ y: 5932, animated: true } as never]);
    at.mockRestore();
    went.mockRestore();
  });

  test("one with nothing in it says where to write, and one brought from a file says which", async () => {
    await open([p("a")], {
      init: (doc) => {
        writeDocument(doc, [p("a")], null);
        setDocumentSource(doc, { name: "menu.docx" }, null);
      },
    });
    expect(words()).toContain("menu.docx");
    await press("Write here");
    expect(hand.shown).toBe("|");
  });

  test("while it is on its way there are no words to write in, and they come in once it is here", async () => {
    let comes = () => {};
    await open([p("a", "Buy flour")], {
      server: (api) => {
        const live = fakeLiveOf.get(api)?.server;
        const { state } = api.live;
        if (live) live.holdReady = true;
        api.live.state = (...args) =>
          new Promise((done) => {
            comes = () => done(state(...args));
          });
      },
    });
    expect(on().getByLabelText("Loading").getAttribute("aria-busy")).toBe("true");
    expect(controls()).toEqual(["Share", "More options", "Ask Ada for a change"]);
    await tell(() => comes());
    expect(controls()).toContain("Buy flour");
    expect(on().queryByLabelText("Loading")).toBeNull();
  });

  test("another kind of file goes to its own screen", async () => {
    const page = await open([p("a", "Buy flour")], { file: { kind: "spreadsheet" } });
    expect(phone.opened).toEqual([{ pathname: "/spreadsheet/[id]", params: { id: page.id } }]);
  });

  test("a document one lost is said so, and can still be left", async () => {
    const page = await open([p("a", "Buy flour")]);
    page.server.closeSockets(page.id, 4404);
    await caughtUp();
    expect(words()).not.toContain("Buy flour");
    expect(words()).toContain("This file doesn't exist or wasn't shared with you");
    expect(controls()).toEqual(["Back to the Drive", "More options"]);
  });
});
