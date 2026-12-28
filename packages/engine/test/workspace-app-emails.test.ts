/** What is taken for an email address in what the server keeps of an app's words (ADR 0409 §6). */
import { expect, test } from "bun:test";
import { withoutEmails } from "../src/workspace-apps/places/emails";

test("an address is told in a line of a log from what only looks like one", () => {
  const told = {
    "to ana.lima+work@mail.example.com, now": "to •••, now",
    "from o'brien@example.com.": "from •••.",
    "<josé@correio.example>": "<•••>",
    "/people?to=ana%40example.com&day=2": "•••&day=2",
    "mailto:ana@example.com": "mailto:•••",
  };
  for (const [line, without] of Object.entries(told)) expect(withoutEmails(line)).toBe(without);
  for (const line of [
    "draw@page.js:12:34",
    "    at run (app.js:1:2) node_modules/@scope/name/index.js",
    "Cannot find react@19.2.0",
    "@ana, look at 3 @ 2.50",
    "render@https://chat.example.com/page.js:1:2",
  ])
    expect(withoutEmails(line)).toBe(line);
});
