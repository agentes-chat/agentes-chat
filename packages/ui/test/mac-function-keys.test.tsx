import { afterEach, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { sweepMacFunctionKeys } from "../src/device";

afterEach(() => cleanup());

function Field({ seen }: { seen: string[] }) {
  const [value, setValue] = useState("");
  return (
    <textarea
      aria-label="field"
      value={value}
      onChange={(e) => {
        seen.push(e.target.value);
        setValue(e.target.value);
      }}
    />
  );
}

test("an arrow's character the macOS app's WebKit left in a field goes, the caret stays, and React hears it", () => {
  const seen: string[] = [];
  const { getByLabelText } = render(<Field seen={seen} />);
  const field = getByLabelText("field") as HTMLTextAreaElement;
  // As WebKit leaves it: in the field, with no event React saw.
  field.value = "안녕하세요";
  field.setSelectionRange(3, 3);
  sweepMacFunctionKeys(field);
  expect(field.value).toBe("안녕하세요");
  expect(field.selectionStart).toBe(2);
  expect(seen.at(-1)).toBe("안녕하세요");
});

test("a field without one is left alone", () => {
  const seen: string[] = [];
  const { getByLabelText } = render(<Field seen={seen} />);
  const field = getByLabelText("field") as HTMLTextAreaElement;
  sweepMacFunctionKeys(field);
  expect(seen).toEqual([]);
});
