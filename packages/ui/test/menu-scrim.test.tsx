import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { setupDom } from "../testing/dom";

setupDom();

import { act, fireEvent, render, within } from "@testing-library/react";
import { Button, Menu, MenuItem, Select } from "../src";

const body = () => within(document.body);
const press = async (el: Element, key: string) => {
  await act(async () => fireEvent.keyDown(el, { key }));
  await act(() => new Promise((r) => setTimeout(r, 0)));
};
const scrim = () => document.querySelector(".ac-menu__scrim");

test("an open menu or select has a sheet over the page and under it, gone once closed", async () => {
  render(
    <>
      <Menu trigger={<Button>More</Button>}>
        <MenuItem>Rename</MenuItem>
      </Menu>
      <Select aria-label="Role" value="a" onValueChange={() => {}} options={[{ value: "a", label: "Admin" }]} />
    </>,
  );
  for (const [opener, list] of [
    [body().getByRole("button", { name: "More" }), "menu"],
    [body().getByRole("combobox", { name: "Role" }), "listbox"],
  ] as const) {
    expect(scrim()).toBeNull();
    await press(opener, "Enter");
    const open = body().getByRole(list);
    // Before it in the body: on one layer, what comes later is on top.
    expect(scrim()?.compareDocumentPosition(open)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await press(open, "Escape");
    expect(body().queryByRole(list)).toBeNull();
  }
  expect(scrim()).toBeNull();
});

test("the body ignores Radix's pointer-events lock, which restyles every element of the page", () => {
  const css = readFileSync(new URL("../src/styles/components.css", import.meta.url), "utf8");
  expect(css).toMatch(/\nbody \{[^}]*pointer-events: auto !important;/);
  // What takes the presses in its place covers the window.
  expect(css).toMatch(/\.ac-menu__scrim \{\s*position: fixed;\s*inset: 0;/);
});
