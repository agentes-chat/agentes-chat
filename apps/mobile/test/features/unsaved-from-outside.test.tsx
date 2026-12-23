import { beforeEach, expect, test } from "bun:test";
import { type ReactNode, useState } from "react";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { tell } from "../native";
import {
  ENG_ID,
  field,
  ORG_ID,
  on,
  phone,
  press,
  Stacked,
  seedState,
  settle,
  show,
  swipeBack,
  type,
  until,
} from "../render";

const { SectionSheetStack } = await import("../../src/features/dock/SectionSheet");
const { NewIssueForm } = await import("../../src/features/issues/NewIssueForm");
const { markSignedIn, orgValueName, placeKey, setServer } = await import("../../src/lib/server");
const { writeValue } = await import("../../src/lib/storage");
const { PushProvider } = await import("../../src/providers/push");
const { useOrg } = await import("../../src/providers/org");
const { router } = await import("../../src/ui/navigation");
const { redirectSystemPath } = await import("../../app/+native-intent");
const { default: LinkScreen } = await import("../../app/(app)/(main,sheet)/link");

const OTHER = "org-other";
const CHAT = "c-other";
/** The workspace on screen. */
const Where = () => <output>{useOrg().org?.name}</output>;
const workspace = () => on().getByRole("status", { hidden: true }).textContent;

/** The section's sheet slides away, whoever closed it. */
let sheetGone = async () => {};
function InSheet({ children }: { children?: ReactNode }) {
  const [up, setUp] = useState(true);
  sheetGone = async () => {
    await act(async () => setUp(false));
    await settle();
  };
  return up ? <SectionSheetStack screenOptions={() => ({})}>{children}</SectionSheetStack> : null;
}

beforeEach(() => writeValue(orgValueName(placeKey()), ORG_ID));
async function open(first: ReactNode) {
  const state = seedState();
  const [own] = state.me?.organizations ?? [];
  if (own) state.me?.organizations.push({ ...own, id: OTHER, name: "Globex" });
  const screens = {
    "/issues/new": NewIssueForm,
    "/link": LinkScreen,
    "/chat/[channelId]": () => <p>A conversation</p>,
  };
  await show(
    <PushProvider>
      <Where />
      <Stacked first={first} screens={screens} />
    </PushProvider>,
    { state },
  );
}
const go = async (href: string) => {
  await act(async () => router.push(href as never));
  await settle(8);
};
/** A form with something not saved: pushed over Chats, or in a section's sheet. */
const pushedForm = async () => {
  await open(<p>Chats</p>);
  await go("/issues/new");
  sheetGone = async () => {};
};
const sheetForm = () =>
  open(
    <InSheet>
      <NewIssueForm />
    </InSheet>,
  );

let taps = 0;
/** Taps a notification about a conversation of the other workspace, on this server or another one. */
async function tapNotification(server?: string) {
  const data = { server, orgId: OTHER, kind: "mention", channelId: CHAT };
  const request = { identifier: `n${taps++}`, content: { data } };
  await act(async () => tell("notification tapped", { actionIdentifier: "open", notification: { request } }));
  await settle(8);
}
/** Opens a link to that conversation, from another app: another tap each time. */
const followLink = (org = OTHER) => go(`/link?org=${org}&tap=${taps++}&to=${encodeURIComponent(`/chat/${CHAT}`)}`);

const asking = () => on().queryAllByRole("alertdialog").length;
/** The screens opened that are the conversation asked for. */
const chats = () => phone.opened.filter((to) => String(to).includes(`/chat/${CHAT}`));

test.each([
  ["a notification", "a pushed form", () => tapNotification(), pushedForm],
  ["a notification", "a form in a section's sheet", () => tapNotification(), sheetForm],
  ["a link", "a pushed form", () => followLink(), pushedForm],
  ["a link", "a form in a section's sheet", () => followLink(), sheetForm],
])(
  "%s of another workspace over %s not saved asks once: kept, nothing moved; discarded, it opens",
  async (_, __, follow, form) => {
    await form();
    await type("Title", "Ship it");
    await follow();
    await press("Keep editing");
    expect([asking(), workspace(), field("Title").value]).toEqual([0, "Acme", "Ship it"]);
    await type("Title", "");
    await sheetGone();
    expect([workspace(), chats()]).toEqual(["Acme", []]);

    await form();
    await type("Title", "Ship it");
    await follow();
    expect([workspace(), chats()]).toEqual(["Acme", []]);
    await press("Discard");
    expect(asking()).toBe(0);
    await sheetGone();
    await settle(8);
    expect([workspace(), chats().length, phone.opened.at(-1)]).toEqual(["Globex", 1, chats()[0]]);
  },
);

test("a notification of another workspace over a section's sheet opens its screen, not Chats after it", async () => {
  await open(<InSheet />);
  await tapNotification();
  await sheetGone();
  expect([workspace(), chats().length, phone.opened.at(-1)]).toEqual(["Globex", 1, chats()[0]]);
});

test("a notification from another server over a form not saved asks before the app moves there", async () => {
  const here = placeKey();
  const there = "https://chat.example.com";
  markSignedIn(there);
  await pushedForm();
  await type("Title", "Ship it");
  await tapNotification(there);
  await press("Keep editing");
  await act(() => new Promise((r) => setTimeout(r, 500)));
  expect([placeKey(), field("Title").value]).toEqual([here, "Ship it"]);
  await tapNotification(there);
  await press("Discard");
  await until(() => expect(placeKey()).toBe(there));
  expect(asking()).toBe(0);
  await act(() => setServer(here));
});

test("a link that is looked up first, to this workspace, leaves what isn't saved in front of the person who stays", async () => {
  await sheetForm();
  await type("Title", "Ship it");
  await followLink(ORG_ID);
  await press("Keep editing");
  expect([asking(), field("Title").value, chats()]).toEqual([0, "Ship it", []]);
  await followLink(ORG_ID);
  await press("Discard");
  expect([asking(), chats().length]).toEqual([0, 1]);

  // Over a pushed form it opens on top, and back goes to the form as it was.
  await pushedForm();
  await type("Title", "Ship it");
  await followLink(ORG_ID);
  expect([asking(), chats().length]).toEqual([0, 1]);
  await swipeBack();
  expect(field("Title").value).toBe("Ship it");
});

test("a link from outside to this workspace asks before it takes a section's sheet with what isn't saved in it", async () => {
  const path = `agenteschat:///chat/${ENG_ID}`;
  const follow = async () => {
    let to = "";
    await act(async () => {
      to = redirectSystemPath({ path, initial: false });
    });
    return to;
  };
  await sheetForm();
  expect(await follow()).toBe(`/(main)/chat/${ENG_ID}`);
  await type("Title", "Ship it");
  expect(await follow()).toBe("");
  await press("Keep editing");
  expect(phone.opened).toEqual([]);
  await follow();
  await press("Discard");
  expect([asking(), phone.opened]).toEqual([0, [`/(main)/chat/${ENG_ID}`]]);
});
