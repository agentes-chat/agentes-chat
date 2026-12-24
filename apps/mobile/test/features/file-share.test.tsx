import { expect, test } from "bun:test";
import { asked, controls, ORG_ID, press, show, until, words } from "../render";

const { FileShareSheet } = await import("../../src/features/files/ShareSheet");

test("who sees a file is saved from the sheet's bar, what was changed kept while its public link is looked at", async () => {
  const { state } = await show(<FileShareSheet id="notes" onClose={() => {}} />, {
    server: (api) => {
      const { get, upload } = api.artifacts;
      const file = upload(ORG_ID, new File(["Milk"], "notes.txt", { type: "text/plain" }));
      api.artifacts.get = async (orgId) => get(orgId, (await file).id);
    },
  });
  await until(() => expect(controls()).toContain("Save"));
  expect(controls().indexOf("Save")).toBe(1);
  await press("Public link");
  await until(() => expect(words()).toContain("Public link"));
  expect(controls()).not.toContain("Save");
  await press("Back");
  await press("Save");
  expect(asked(state, "artifacts.setAccess")).toHaveLength(1);
});
