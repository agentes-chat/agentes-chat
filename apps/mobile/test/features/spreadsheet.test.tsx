import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { closeAllLiveRooms } from "@agenteschat/client";
import type { FakeLiveServer } from "@agenteschat/client/live/testing";
import { initLiveDoc, SYSTEM } from "@agenteschat/live";
import { addSheet, sheetLocale } from "@agenteschat/live/spreadsheet";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { fakeLiveOf } from "../../../web/test/fake-api";
import { disk } from "../disk";
import { longPresses } from "../native";
import { phone, press, settle, show, until, words } from "../render";

const { SpreadsheetScreen } = await import("../../src/features/live-files/spreadsheet/SpreadsheetScreen");
const { commitCell } = await import("../../src/features/live-files/spreadsheet/edit");

let socketTo: (url: string) => unknown = () => null;
const { WebSocket } = globalThis;
globalThis.WebSocket = function PhoneSocket(url: string) {
  return socketTo(url);
} as never;
afterAll(() => {
  globalThis.WebSocket = WebSocket;
});
beforeEach(() => disk.clear());
afterEach(closeAllLiveRooms);

const FILE = "sheet-1";
/** The file's sheets as the server has them: what everyone else gets. */
let theirs: () => unknown;
/** Opens a file of two sheets, the first with two rows of prices. */
async function open() {
  await show(<SpreadsheetScreen id={FILE} />, {
    server: (api) => {
      const server = fakeLiveOf.get(api)?.server as FakeLiveServer;
      server.addFile(FILE, {
        kind: "spreadsheet",
        init: (doc) => {
          initLiveDoc(doc, "spreadsheet", { sheetName: "Prices" });
          const [sheet = ""] = doc.getArray<string>("sheetOrder").toArray();
          for (const [row, text] of ["Tea", "Jam"].entries())
            commitCell(doc, { sheet, row, col: 0 }, text, sheetLocale("en"));
          addSheet(doc, "Costs", SYSTEM);
        },
      });
      socketTo = server.socketFactory();
      theirs = () => {
        const { doc } = server.file(FILE);
        return JSON.stringify([doc.getArray("sheetOrder"), doc.getMap("sheets")]);
      };
    },
  });
  await until(() => expect(words()).toContain("A1"));
}
/** Holds the first cell: its menu opens. */
async function holdCell() {
  const [hold] = [...document.querySelectorAll("[data-gesture]")].flatMap((el) => longPresses.get(el) ?? []);
  await act(async () => hold?.onActivate({ x: 60, y: 30 }));
  await settle();
}
const inMenu = async (name: string) => {
  await holdCell();
  await press(name);
};
const inBar = async (name: string) => {
  await press("More options");
  await press(name);
};

test.each([
  ["Paste", inMenu],
  ["Clear", inMenu],
  ["Insert a row above", inMenu],
  ["Insert a row below", inMenu],
  ["Insert a column to the left", inMenu],
  ["Insert a column to the right", inMenu],
  ["Sort A to Z", inMenu],
  ["Delete the row", inMenu],
  ["Delete the column", inMenu],
  ["New sheet", inBar],
  ["Duplicate sheet", inBar],
  ["Delete sheet", inBar],
])("%s in a live spreadsheet reaches everyone, and Undo takes it back", async (name, choose) => {
  await open();
  const before = theirs();
  phone.copied.push("Bread");
  await choose(name);
  if (name === "Delete sheet") await press("Delete sheet");
  await until(() => expect(theirs()).not.toBe(before));
  await inBar("Undo");
  await until(() => expect(theirs()).toBe(before));
});
