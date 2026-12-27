import { expect, test } from "bun:test";
import { el, live, setupLive } from "./live";

setupLive();

test("words are replaced up to the end asked for, though the first of them hold that too", async () => {
  const page = await live(`<label>Offer <textarea id="offer">It costs R$ 10. We deliver. Call us.</textarea></label>`);
  const { ok } = await page.run('replace "It costs R$ 10. We" to "." = Free delivery.');
  expect(ok).toBe(true);
  expect(el<HTMLTextAreaElement>("offer").value).toBe("Free delivery. Call us.");
});
