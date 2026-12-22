import { expect, test } from "bun:test";
import { ORG_ID, phone, press, show } from "../render";

const { MessageText } = await import("../../src/features/chat/MessageText");
const { ownLinkHref } = await import("../../src/features/links/app-links");
const { serverUrl } = await import("../../src/lib/server");

test("a link in a message to a page the app has opens it here, in its words or in a table; any other site on the web", async () => {
  const page = (path: string) => `${serverUrl()}/org/${ORG_ID}/${path}`;
  const here = (path: string) => ownLinkHref(page(path), serverUrl());
  await show(
    <MessageText
      body={`See [the roles](${page("settings/roles")}) or [the news](https://example.com/news).

| Page |
|---|
| [Routines](${page("routines")}) |`}
    />,
  );
  await press("the roles");
  await press("the news");
  await press("Routines");
  expect(here("routines")).toContain("routines");
  expect(phone.opened).toEqual([here("settings/roles"), here("routines")]);
  expect(phone.links).toEqual(["https://example.com/news"]);
});
