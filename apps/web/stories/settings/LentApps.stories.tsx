import type { WorkspaceAppAccount, WorkspaceAppEntry } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen as page, userEvent, waitFor } from "storybook/test";
import type { FakeState } from "../../test/fake-api";
import { fakeSignInAccount } from "../../test/fakes/app-sign-in";
import {
  type FakeAppAccess,
  fakeAccountOfKey,
  fakeAccounts,
  fakeAppAccess,
  fakeAppAccount,
  fakeAppEntry,
  fakeAppView,
  fakeLentView,
  fakeOwnAccount,
  fakeOwnAccounts,
  fakeViewRead,
} from "../../test/fakes/workspace-apps";
import { ORG_ID, screen } from "../app";

/* What each Workspace app holds of a person's own, in their settings (ADR 0409 §8): the list, and an app's page. */
const meta = {
  title: "Web/Settings/Lent apps",
  tags: ["long-text"],
  parameters: {
    covers: {
      route: "/org/$orgId/settings/lent/$app",
      files: [
        "components/workspace-app/LentApps.tsx",
        "components/workspace-app/LentApp.tsx",
        "components/workspace-app/ViewReads.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const LONG_NAME = "Orders and invoices of the shops of the whole south region";
const found = (selector: string) =>
  waitFor(() => expect(document.querySelector(selector)).not.toBeNull(), { timeout: 5000 });
const form = { over: "c-1", fields: fakeAppAccount("mail").form?.fields ?? [] };
const mail = fakeOwnAccount("mail", { state: "connected", connectedAs: "ana@example.com", form });

type App = Partial<WorkspaceAppEntry> & {
  held?: WorkspaceAppAccount[];
  access?: Pick<FakeAppAccess, "mine" | "inMyName" | "closed" | "keys">;
};
const at = (path: string, apps: Record<string, App>, shown = ".ac-setrow", play?: () => Promise<void>): StoryObj => {
  const entries = Object.entries(apps).map(([id, { held: _, access: __, ...over }]) =>
    fakeAppEntry(id, { draft: false, ...over }),
  );
  return screen(`/org/${ORG_ID}/settings/lent${path}`, {
    state: (s: FakeState): FakeState => ({
      ...s,
      workspaceAppList: { on: true, ask: null, apps: entries },
      appAccesses: entries.map(({ id, handle, name }) =>
        fakeAppAccess({
          app: { id, handle, name, draft: false },
          ...fakeAccounts(...(apps[handle]?.held ?? [])),
          ...apps[handle]?.access,
        }),
      ),
    }),
    play: async () => {
      await found(shown);
      await play?.();
    },
  });
};

export const List = at("", {
  orders: { name: "Orders", held: [mail] },
  radar: { name: "Radar", held: [mail], access: { mine: fakeLentView({ away: true }) } },
  stock: { name: "Stock", muted: true },
  agenda: { name: "Agenda", held: [fakeOwnAccount("calendar", { state: "needs_reconnect", form })] },
});
/** More than fit, with long names, and one that needs the person. */
export const LongList = at(
  "",
  Object.fromEntries(
    Array.from({ length: 24 }, (_, i) => [
      `app-${i}`,
      {
        name: i % 5 === 0 ? `${LONG_NAME} ${i}` : `App ${i}`,
        muted: i % 3 === 0,
        held:
          i === 10
            ? [
                { ...mail, account: "personal_mailbox_of_the_whole_south_region", state: "needs_reconnect" },
                { ...mail, account: "calendar" },
                { ...mail, account: "drive_of_the_whole_south_region" },
              ]
            : i % 4 === 0
              ? [mail]
              : [],
      },
    ]),
  ),
);
export const NoApps = at("", {}, ".ac-empty");

export const OneApp = at("/orders", { orders: { held: [mail] } });
/** Every state an account can be in, with the longest words. */
export const OneAppWorst = at("/orders", {
  orders: {
    name: LONG_NAME,
    muted: true,
    held: [
      {
        ...mail,
        account: "personal_mailbox_of_the_whole_south_region",
        connectedAs: "ana.maria.souza.de.oliveira@southern-region.shops-and-invoices.example.com",
        hosts: ["imap.southern-region.shops-and-invoices.example.com", "smtp.example.com"],
        own: {
          away: true,
          newHosts: ["files.southern-region.shops-and-invoices.example.com"],
          newFields: ["password_of_the_whole_south_region"],
          takenBackAt: null,
        },
      },
      fakeOwnAccount("bank", { state: "needs_reconnect", said: "The password of this account expired", form }),
      fakeOwnAccount("calendar", { own: { takenBackAt: "2026-01-10T11:00:00Z" } }),
      fakeOwnAccount("shop"),
    ],
  },
});
export const AsksNothing = at("/orders", { orders: {} }, ".ac-empty");

const takesBack = async () => {
  const buttons = document.querySelectorAll<HTMLElement>(".ac-setrow .ac-btn");
  const last = buttons.item(buttons.length - 1);
  await userEvent.click(last);
  await found('[role="dialog"] .ac-btn--danger');
};
export const TakingBack = at("/orders", { orders: { held: [mail] } }, ".ac-setrow .ac-btn", takesBack);
export const TakingBackSignedIn = at(
  "/orders",
  {
    orders: {
      name: LONG_NAME,
      held: [{ ...fakeSignInAccount("drive_of_the_whole_south_region"), state: "connected", own: mail.own }],
    },
  },
  ".ac-setrow .ac-btn",
  takesBack,
);

const day = (n: number) => ({ day: `2026-01-${n}`, lastAt: `2026-01-${n}T09:44:00.000Z` });
const inMyName = [
  fakeViewRead(day(15)),
  fakeViewRead({
    ...day(14),
    channel: { id: "c-ops", name: "operations-of-the-whole-south-region-and-its-warehouses" },
    reads: 48_000,
    items: 1_204_377,
    away: { by: "schedule", name: "everyMorningBeforeTheShopsOfTheSouthRegionOpen", ended: "failed" },
  }),
  fakeViewRead({ ...day(14), channel: null, items: 31, reads: 1 }),
  fakeViewRead({ ...day(13), kind: "files", channel: null, items: 7, away: { by: "agent", name: "", ended: null } }),
  fakeViewRead({ ...day(13), kind: "wiki", channel: null, items: 1, reads: 1 }),
  fakeViewRead({
    ...day(12),
    channel: { id: "c-old", name: null },
    away: { by: "event", name: "", ended: null },
  }),
  fakeViewRead({
    ...day(10),
    kind: "tasks",
    channel: null,
    away: { by: "execution", name: "sweep", ended: "done" },
  }),
];
/** It reads in the person's name, and what it read is listed for them alone. */
export const InYourName = at("/orders", { orders: { held: [mail], access: { mine: fakeLentView(), inMyName } } });
export const InYourNameWorst = at("/orders", {
  orders: {
    name: LONG_NAME,
    access: {
      mine: fakeLentView({ away: true, history: true }),
      inMyName: Array.from({ length: 9 }, () => inMyName)
        .flat()
        .map((read, i) => ({ ...read, id: `read ${i}` })),
    },
  },
});
export const NothingRead = at("/orders", { orders: { access: { mine: fakeLentView() } } }, ".ac-empty");
export const TakenBack = at("/orders", {
  orders: { access: { mine: fakeAppView({ takenBackAt: "2026-01-10T11:00:00Z" }), inMyName: inMyName.slice(0, 2) } },
});
/** One read while they were away, with what started it. */
export const ReadWhileAway = at(
  "/orders",
  { orders: { access: { mine: fakeLentView(), inMyName } } },
  ".ac-setrow",
  async () => {
    await found("button.ac-setrow, .ac-setrow button");
    await userEvent.click(page.getByText(/operations/));
    await found('[role="dialog"] dl');
  },
);
export const TakingTheViewBack = at(
  "/orders",
  { orders: { name: LONG_NAME, access: { mine: fakeLentView() } } },
  ".ac-setrow .ac-btn",
  takesBack,
);
/** It is open to them no more, and what it read stays theirs to look at. */
export const ClosedToYou = at("/orders", { orders: { access: { closed: true, inMyName } } });

/* Several of one kind, such as a person's mailboxes: a row for them all on the app's page, and a page that lists them. */
const MAILBOXES = [
  fakeAccountOfKey("Work", { connectedAs: "ana@work.example.com", why: "app", said: "The password was changed" }),
  fakeAccountOfKey("Home", { connectedAs: "ana@home.example.com" }),
  fakeAccountOfKey("Football club", { connectedAs: null }),
];
const NAME = "personal_mailboxes_of_the_whole_south_region";
const MANY = Array.from({ length: 120 }, (_, n) =>
  fakeAccountOfKey(`The one for the orders of the shops at the harbour, number ${n + 1}`, {
    connectedAs: n % 3 ? "ana.maria.souza.de.oliveira@southern-region.shops-and-invoices.example.com" : null,
    ...(n < 2 ? { why: "app", said: "Your administrator turned off access for apps that aren't on the list" } : {}),
  }),
);
const several = (keys: typeof MAILBOXES, account = "mailbox", over: Parameters<typeof fakeOwnAccounts>[2] = {}) => {
  const { held } = fakeOwnAccounts(account, keys, over);
  return { held, access: { keys } };
};
export const Several = at("/orders", { orders: several(MAILBOXES) });
export const SeveralWorst = at("/orders", {
  orders: {
    name: LONG_NAME,
    ...several(MANY, NAME, { hosts: ["imap.southern-region.shops-and-invoices.example.com"], own: { away: true } }),
  },
});
const list = (...given: Parameters<typeof at>): StoryObj => ({
  ...at(...given),
  parameters: {
    layout: "fullscreen",
    covers: {
      route: "/org/$orgId/settings/lent/$app/$account",
      files: ["components/workspace-app/AccountKeysPage.tsx", "components/workspace-app/TakeBackAccount.tsx"],
    },
  },
});
export const SeveralListed = list("/orders/mailbox", { orders: several(MAILBOXES) });
export const SeveralListedWorst = list(`/orders/${NAME}`, {
  orders: { name: LONG_NAME, ...several(MANY, NAME, { own: { away: true } }) },
});
/** They took the last one back. */
export const SeveralNoneLeft = list("/orders/mailbox", { orders: several([]) }, ".ac-empty");
/** Asked before one of them is taken back, without the rest. */
export const SeveralTakingBack = list(
  `/orders/${NAME}`,
  {
    orders: { name: LONG_NAME, ...several(MANY, NAME) },
  },
  ".ac-setrow .ac-btn",
  takesBack,
);
