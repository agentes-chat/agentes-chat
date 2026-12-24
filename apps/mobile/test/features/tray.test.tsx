import { describe, expect, test } from "bun:test";
import { useState } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { controls, field, on, press, show, type } from "../render";

const { pickOne, showActionSheet } = await import("../../src/features/shared/PickerSheet");
const { Button, SearchField, Sheet, SheetFoot, SheetTitle, TextField, useSheetWay } = await import("../../src/ui");

const sheets = () => on().queryAllByRole("dialog").length;

/** What was answered to each choice asked for. */
let answers: (string | null)[] = [];

const PLACES = [
  { key: "reports", label: "Reports" },
  { key: "contracts", label: "Contracts" },
];

/** A form in a sheet, from which a choice, a menu of actions and a page of its own open. */
function Form() {
  const [name, setName] = useState("");
  const { push } = useSheetWay();
  const where = async () => void answers.push(await pickOne({ title: "Where", options: PLACES }));
  return (
    <>
      <SheetTitle title="New file" />
      <TextField label="Name" value={name} onChangeText={setName} />
      <Button label="Folder" onPress={where} />
      <Button label="More" onPress={() => showActionSheet("More", [{ label: "Move to", onPress: where }])} />
      <Button label="Help" onPress={() => push?.(<SheetTitle title="Help" />)} />
      <SheetFoot>
        <Button label="Create" onPress={() => {}} />
      </SheetFoot>
    </>
  );
}

function Screen() {
  const [open, setOpen] = useState(true);
  return (
    <Sheet open={open} onClose={() => setOpen(false)}>
      <Form />
    </Sheet>
  );
}

const FORM = ["Close", "Folder", "More", "Help", "Create"];

describe("what opens from inside a sheet is its next page", () => {
  test("a choice comes in its place, is answered once, and gives the page back with what was typed in it", async () => {
    answers = [];
    await show(<Screen />);
    await type("Name", "Costs");
    expect(controls()).toEqual(FORM);
    await press("Folder");
    expect([sheets(), controls()]).toEqual([1, ["Back", "Close", "Reports", "Contracts"]]);
    await press("Back");
    expect([answers, controls()]).toEqual([[null], FORM]);
    await press("Folder");
    await press("Contracts");
    expect([answers, controls()]).toEqual([[null, "contracts"], FORM]);
    expect(field("Name").value).toBe("Costs");
  });

  test("closed on the choice, the whole sheet goes and nothing was chosen", async () => {
    answers = [];
    await show(<Screen />);
    await press("Folder");
    await press("Close");
    expect([sheets(), answers]).toEqual([0, [null]]);
  });

  test("what an action of a menu asks next takes the menu's place: back from it is the page the menu opened from", async () => {
    answers = [];
    await show(<Screen />);
    await press("More");
    await press("Move to");
    expect(controls()).toEqual(["Back", "Close", "Reports", "Contracts"]);
    await press("Back");
    expect([answers, controls()]).toEqual([[null], FORM]);
  });

  test("a page with no buttons at its foot doesn't keep the ones of the page before", async () => {
    await show(<Screen />);
    await press("Help");
    expect(controls()).toEqual(["Back", "Close"]);
    await press("Back");
    expect(controls()).toEqual(FORM);
  });
});

test("a search keeps what is typed while its owner is late to take it, and takes the owner's own words", async () => {
  let answer = () => {};
  let clear = () => {};
  function Late() {
    const [query, setQuery] = useState("");
    clear = () => setQuery("");
    return (
      <SearchField
        accessibilityLabel="Find"
        value={query}
        onChangeText={(next) => {
          answer = () => setQuery(next);
        }}
      />
    );
  }
  await show(<Late />);
  await type("Find", "co");
  await act(async () => answer());
  await type("Find", "cos");
  expect(field("Find").value).toBe("cos");
  await act(async () => answer());
  expect(field("Find").value).toBe("cos");
  await act(async () => clear());
  expect(field("Find").value).toBe("");
});
