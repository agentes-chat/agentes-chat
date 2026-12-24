import { describe, expect, test } from "bun:test";
import type { AgentEmailItem, AgentEmailThread, ApiClient, NotificationKind } from "@agenteschat/client";
import i18next from "i18next";
import { fakeAgentEmailOf } from "../../../web/test/fake-api";
import { EMAIL_HEALTH } from "../../../web/test/fakes/agent-email";
import { emailDomainRefusals } from "../../../web/test/fakes/email-domain";
import { FEATURES } from "../../src/features/i18n/locales";
import {
  ADA_ID,
  asked,
  meAsAdmin,
  meWithRole,
  on,
  phone,
  press,
  pressable,
  seedState,
  show,
  submit,
  type,
  until,
  words,
} from "../render";
import { notification, translator } from "./fixtures";

const { AgentProfileScreen } = await import("../../src/features/agents/AgentProfileScreen");
const { AgentEditScreen } = await import("../../src/features/agents/AgentEditScreen");
const { AgentEmailScreen } = await import("../../src/features/agents/AgentEmailScreen");
const { AgentEmailSettingsScreen } = await import("../../src/features/agents/AgentEmailSettingsScreen");
const { AgentEmailThreadScreen } = await import("../../src/features/agents/AgentEmailThreadScreen");
const { NewAgentCardScreen } = await import("../../src/features/agents/NewAgentScreen");
const { startNewAgent } = await import("../../src/features/agents/new-agent-flow");
const { EmailSettingsScreen } = await import("../../src/features/settings/EmailSettingsScreen");
const { EmailDomainScreen } = await import("../../src/features/settings/EmailDomainScreen");
const { domainStage, heldText, itemMarks, smallPercent, unansweredText } = await import(
  "../../src/features/agents/agent-email"
);

const { useNoticeTitle } = await import("../../src/features/activity/noticeTitle");
const { notificationHref } = await import("../../src/features/links/logic");

type Mail = NonNullable<ReturnType<typeof fakeAgentEmailOf.get>>;
const ADDRESS = "ada@acme.agents.example.com";

/** The workspace's agents have email, set up further by `more`. */
const withMail =
  (more: (mail: Mail) => void = () => {}, ownDomain = false) =>
  (api: ApiClient) => {
    const mail = fakeAgentEmailOf.get(api) as Mail;
    mail.on(undefined, ownDomain);
    more(mail);
  };
const adaOf = (mail: Mail) => mail.settings.get(ADA_ID) as NonNullable<ReturnType<Mail["settings"]["get"]>>;

const thread = (over: Partial<AgentEmailThread> = {}): AgentEmailThread => ({
  id: "th-1",
  name: "Northwind Supplies",
  address: "orders@northwind.example.com",
  subject: "Quote for 40 desk chairs",
  snippet: "The quote is attached.",
  at: "2026-01-05T10:31:00.000Z",
  lastIsOurs: false,
  files: 0,
  state: null,
  reason: null,
  ...over,
});
const item = (over: Partial<AgentEmailItem> = {}): AgentEmailItem => ({
  id: "it-1",
  direction: "in",
  fromName: "Northwind Supplies",
  fromAddress: "orders@northwind.example.com",
  to: [ADDRESS],
  cc: [],
  at: "2026-01-05T10:31:00.000Z",
  text: "The quote is attached.",
  state: "received",
  reason: null,
  attachments: [],
  sentBy: null,
  ...over,
});

describe("what the codes say", async () => {
  const t = await translator("en");
  const names = { name: "Ada", org: "Acme" };

  test("why an email was held, an unknown code included", () => {
    expect(heldText(t, "phishing")).toBe("Looks like phishing");
    expect(heldText(t, "unauthenticated_sender")).toBe("We couldn't confirm who sent it");
    expect(heldText(t, "something_new")).toBe("We couldn't check it for safety");
  });

  test("why one got no answer: the rule there is now, nothing for a code this build doesn't know", () => {
    expect(unansweredText(t, "not_allowed", { ...names, writers: "team" })).toBe("Only your team can write to Ada");
    expect(unansweredText(t, "not_allowed", { ...names, writers: "list" })).toBe("Not on Ada's list");
    expect(unansweredText(t, "not_allowed", { ...names, writers: "anyone" })).toBeNull();
    expect(unansweredText(t, "workspace_paused", names)).toBe("Acme is paused");
    expect(unansweredText(t, "constructor", names)).toBeNull();
  });

  test("how one of the agent's own went out, and what became of it", () => {
    const said = (
      state: string,
      sentBy: AgentEmailItem["sentBy"],
      { answers = true, reason = null as string | null } = {},
    ) =>
      itemMarks(
        t,
        { direction: "out", state, reason, sentBy },
        { answers, nameOf: (id) => (id === "u1" ? "Walter" : null) },
        names,
      ).map((mark) => mark.text);
    expect(said("sent", "itself")).toEqual(["Answered by itself"]);
    expect(said("sent", "itself", { answers: false })).toEqual(["Sent by itself"]);
    expect(said("delivered", { userId: "u1" })).toEqual(["Approved by Walter"]);
    expect(said("sending", { userId: "u9" })).toEqual(["Approved by someone who left", "Sending"]);
    expect(said("bounced", null)).toEqual(["Bounced. The address doesn't accept email."]);
    expect(said("bounced", null, { reason: "soft_bounce" })).toEqual([
      "Bounced. The address couldn't take it this time.",
    ]);
    expect(said("complained", null)).toEqual(["Marked as spam by the person who got it."]);
    expect(said("failed", null)).toEqual(["This email wasn't sent."]);
  });

  test("agents moving to the domain are counted as Russian and Polish count", async () => {
    const say = async (lng: "ru" | "pl") => {
      const i18n = i18next.createInstance();
      await i18n.init({ lng, resources: { [lng]: { translation: { mobile: FEATURES[lng] } } } });
      return [1, 2, 5, 21].map((count) => i18n.t("mobile.agentMail.domain.used.moving", { count, domain: "x.com" }));
    };
    expect((await say("ru")).map((line) => line.split(" ").slice(0, 3).join(" "))).toEqual([
      "1 агент переходит",
      "2 агента переходят",
      "5 агентов переходят",
      "21 агент переходит",
    ]);
    expect((await say("pl")).map((line) => line.split(" ").slice(0, 3).join(" "))).toEqual([
      "1 agent przechodzi",
      "2 agentów przechodzi",
      "5 agentów przechodzi",
      "21 agentów przechodzi",
    ]);
  });

  test("a small share is never rounded away", () => {
    expect(smallPercent("en", 0.0006)).toBe("0.06%");
    expect(smallPercent("en", 0.001)).toBe("0.1%");
    expect(smallPercent("en", 0.043)).toBe("4.3%");
    expect(smallPercent("en", 0.05)).toBe("5%");
  });

  test("a ready domain with no records left is lost, not ready", () => {
    const domain = { state: "ready", records: null, inUse: true, moving: 0 };
    expect(domainStage(domain as never)).toBe("lost");
    expect(domainStage({ ...domain, state: "expired" } as never)).toBe("expired");
    expect(domainStage({ ...domain, state: "expired", wasReady: true } as never)).toBe("letGo");
  });
});

describe("a server with no email for agents, or an older one", () => {
  test("shows nothing of it: not on the agent, not on a new one, not in the settings", async () => {
    await show(<AgentProfileScreen id={ADA_ID} />);
    expect(pressable(/^Email/)).toBeNull();
    await show(<AgentEmailScreen id={ADA_ID} />);
    expect(words()).toContain("This isn't here anymore");
    await show(<EmailSettingsScreen />);
    expect(words()).toContain("This isn't here anymore");
  });
});

describe("on the agent's page", () => {
  test("its address opens its email, and copies", async () => {
    await show(<AgentProfileScreen id={ADA_ID} />, { server: withMail() });
    expect(words()).toContain(ADDRESS);
    expect(pressable("Copy address")).not.toBeNull();
    await press("Email");
    expect(phone.opened.at(-1)).toEqual({ pathname: "/agent-email/[id]", params: { id: ADA_ID } });
  });

  test("a new handle leaves the address as it was, and says so", async () => {
    await show(<AgentEditScreen id={ADA_ID} />, { server: withMail() });
    expect(words()).not.toContain("email address stays");
    await type("Mentions", "ada-two");
    expect(words()).toContain(`Ada's email address stays ${ADDRESS}.`);
  });
});

describe("its email", () => {
  const open = (more?: (mail: Mail) => void, options = {}) =>
    show(<AgentEmailScreen id={ADA_ID} />, { server: withMail(more), ...options });

  test("lists who wrote, about what, and what waits, was held or got no answer", async () => {
    await open((mail) => {
      mail.threads.set(ADA_ID, [
        thread(),
        thread({ id: "th-2", name: null, subject: "", state: "waiting" }),
        thread({ id: "th-3", name: "Accounts", state: "held", reason: "phishing", snippet: "" }),
        thread({ id: "th-4", name: "Lin", state: "not_answered", reason: "run_failed" }),
      ]);
    });
    expect(words()).toContain("Quote for 40 desk chairs");
    expect(words()).toContain("(no subject)");
    expect(words()).toContain("Not answered");
    // One held is only named: no way into it.
    expect(words()).toContain("Accounts");
    expect(pressable(/^Accounts/)).toBeNull();
    await press(/^Northwind Supplies/);
    expect(phone.opened.at(-1)).toEqual({
      pathname: "/agent-email-thread/[id]",
      params: { id: ADA_ID, thread: "th-1" },
    });
    await press(/^Held back/);
    expect(words()).toContain("Looks like phishing");
    expect(words()).not.toContain("Not answered");
  });

  test("empty, and each filter and search with nothing", async () => {
    await open();
    expect(words()).toContain(`Anyone can write to Ada at ${ADDRESS}.`);
    await open((mail) => {
      adaOf(mail).writers = "team";
    });
    expect(words()).toContain(`People in Acme can write to Ada at ${ADDRESS}.`);
    await open((mail) => mail.threads.set(ADA_ID, [thread()]));
    await press(/^Waiting for you/);
    expect(words()).toContain("Nothing is waiting for you");
    await press(/^Held back/);
    expect(words()).toContain("Suspicious email waits here, and Ada never reads it.");
    await press("All");
    await type("Search email", "invoice");
    await until(() => expect(words()).toContain("No email matches “invoice”"));
    await press(on().getByText("Clear search"));
    await until(() => expect(words()).toContain("Quote for 40 desk chairs"));
  });

  test("off, on its way and refused: each says so, with its way out", async () => {
    const { state } = await open((mail) => Object.assign(adaOf(mail), { enabled: false, state: "off" }));
    expect(words()).toContain("Ada's email is off");
    await press("Turn on email");
    expect(asked(state, "agentEmail.update").at(-1)).toEqual([expect.anything(), ADA_ID, { enabled: true }]);
    await open((mail) => Object.assign(adaOf(mail), { state: "creating" }));
    expect(words()).toContain("Setting up Ada's address");
    expect(words()).not.toContain("Search email");
    await open((mail) => Object.assign(adaOf(mail), { state: "failed" }));
    expect(words()).toContain("Ada's address isn't ready yet");
    expect(pressable("Try again")).not.toBeNull();
  });

  test("what stops it from answering, with the line where sending pauses", async () => {
    await open((mail) => {
      mail.notice = "plan";
    });
    await press("Change the AI plan");
    expect(phone.opened).toHaveLength(1);
    await open((mail) => {
      mail.health = EMAIL_HEALTH.bounceWarning;
    });
    expect(words()).toContain("4.3% bounced in the last 7 days. At 5% sending pauses");
    await open((mail) => {
      mail.health = EMAIL_HEALTH.complaintWarning;
    });
    expect(words()).toContain("0.06% did in the last 7 days. At 0.1% sending pauses");
    await open((mail) => {
      mail.health = EMAIL_HEALTH.complaintPaused;
    });
    expect(words()).toContain("0.2% of the people who got Acme's emails marked them as spam");
    expect(words()).toMatch(/Agents can't send email until \w+day/);
  });

  test("the longest names and addresses are given whole", async () => {
    const long = `${"a".repeat(32)}@${"w".repeat(24)}.agents.example.com`;
    const from = "bartholomew.fitzgerald-montgomery@northwind-industries-holdings.example.com";
    await open((mail) => {
      adaOf(mail).address = long;
      mail.threads.set(ADA_ID, [thread({ name: null, address: from, state: "not_answered", reason: "not_allowed" })]);
      adaOf(mail).writers = "list";
    });
    expect(words()).toContain(long);
    expect(words()).toContain(from);
    expect(words()).toContain("Not on Ada's list");
  });

  test("is for who edits the agent alone", async () => {
    const state = seedState();
    meWithRole(state, []);
    await open(undefined, { state });
    expect(words()).toContain("This isn't here anymore");
    expect(asked(state, "agentEmail.list")).toEqual([]);
  });
});

describe("a conversation", () => {
  const open = (items: AgentEmailItem[], subject = "Quote for 40 desk chairs") =>
    show(<AgentEmailThreadScreen id={ADA_ID} thread="th-1" />, {
      server: withMail((mail) => mail.conversations.set("th-1", { id: "th-1", subject, items })),
    });

  test("each email in its words, its files by name and how the agent's own went out", async () => {
    await open([
      item({ attachments: [{ name: "quote-1042.pdf", size: 48_000 }] }),
      item({
        id: "it-2",
        direction: "out",
        fromAddress: ADDRESS,
        to: ["orders@northwind.example.com"],
        sentBy: "itself",
        state: "sent",
        text: "Thanks.",
      }),
    ]);
    expect(words()).toContain("quote-1042.pdf · 47 kB");
    expect(words()).toContain("to orders@northwind.example.com");
    expect(words()).toContain("Answered by itself");
    await press("Ask Ada about this");
    expect(phone.opened).toHaveLength(1);
  });

  test("what a stranger wrote is plain words: no HTML, no link, no picture", async () => {
    const text = '<img src="https://t.example.com/p.gif"><b>Hi</b> [pay](https://bank.example.com) `x` **now**';
    await open([item({ text, fromName: "<b>Bank</b>" })], "<i>Hello</i>");
    expect(words()).toContain(text);
    expect(words()).toContain("<b>Bank</b>");
    expect(document.querySelector("img, a, b, i")).toBeNull();
    expect(on().queryAllByRole("link")).toEqual([]);
  });

  test("one that waits on a person opens the request, one that failed says so", async () => {
    const inList = (over: Partial<AgentEmailThread>) =>
      show(<AgentEmailThreadScreen id={ADA_ID} thread="th-1" />, {
        server: withMail((mail) => {
          mail.threads.set(ADA_ID, [thread(over)]);
          mail.conversations.set("th-1", { id: "th-1", subject: "Quote", items: [item()] });
        }),
      });
    await inList({ state: "waiting" });
    expect(words()).toContain("Ada needs your answer to go on.");
    await press("See the request");
    expect(phone.opened.at(-1)).toEqual({ pathname: "/activity", params: { filter: "waiting" } });
    await inList({ state: "not_answered", reason: "run_failed" });
    expect(words()).toContain("Something went wrong while Ada was answering.");
  });

  test("one held gives why, never its words", async () => {
    await open([item({ state: "held", reason: "injection", text: null })]);
    expect(words()).toContain("Tries to give the agent orders");
    expect(words()).toContain("Ada never reads it.");
  });
});

describe("its settings", () => {
  const open = (more?: (mail: Mail) => void) =>
    show(<AgentEmailSettingsScreen id={ADA_ID} />, { server: withMail(more) });

  test("who can write saves at once, and a list takes addresses and domains", async () => {
    const { state } = await open();
    const saved = () => asked(state, "agentEmail.update").at(-1)?.[2];
    expect(words()).toContain("Answers to strangers can use what is in Ada's instructions");
    await press("People in Acme");
    expect(saved()).toEqual({ writers: "team" });
    expect(words()).not.toContain("Answers to strangers");
    await press("Only who I list");
    await type("Add an address", "not an address");
    await submit("Add an address");
    expect(words()).toContain("Use an email or @domain.com.");
    expect(saved()).toEqual({ writers: "list" });
    await type("Add an address", "Lin@example.com, @example.org");
    await press("Add an address");
    expect(saved()).toEqual({ writerRules: ["lin@example.com", "@example.org"] });
    expect(words()).toContain("@example.org");
  });

  test("off, only the switch is left", async () => {
    const { state } = await open();
    await press("Email address");
    expect(asked(state, "agentEmail.update").at(-1)?.[2]).toEqual({ enabled: false });
    expect(words()).not.toContain("Who can write to it");
  });
});

describe("a new agent", () => {
  test("gets the address shown, or none when switched off", async () => {
    startNewAgent({
      what: "Answers customers",
      suggested: "Lia",
      from: null,
      channelId: null,
      accountId: null,
      levels: {},
      mail: {},
    });
    const { state } = await show(<NewAgentCardScreen />, { server: withMail() });
    expect(words()).toContain("lia@acme.agents.example.com");
    await press("Email address");
    expect(words()).not.toContain("lia@acme.agents.example.com");
    await press("Create Lia");
    expect(asked(state, "agents.create").at(-1)?.[1]).toMatchObject({ handle: "lia", email: false });
  });
});

describe("the workspace's email", () => {
  test("turning everyone off asks first, turning one off doesn't", async () => {
    const { state } = await show(<EmailSettingsScreen />, { server: withMail() });
    const saved = () => asked(state, "agentEmail.updateWorkspace").at(-1)?.[1];
    expect(words()).toContain("Works right away, nothing to set up");
    await press("Ada");
    expect(saved()).toEqual({ agentIds: [ADA_ID], enabled: false });
    await press("All agents");
    expect(saved()).toEqual({ agentIds: "all", enabled: true });
    await press("All agents");
    expect(on().queryByRole("alertdialog", { name: "Turn off email for all agents?" })).not.toBeNull();
    await press("Turn off");
    expect(saved()).toEqual({ agentIds: "all", enabled: false });
    await press("New agents get an address");
    expect(saved()).toEqual({ newAgents: false });
    // No domain of its own to offer here.
    expect(words()).not.toContain("Use your own domain");
  });

  test("is for who configures the workspace", async () => {
    const state = seedState();
    meWithRole(state, []);
    await show(<EmailSettingsScreen />, { state, server: withMail() });
    expect(asked(state, "agentEmail.workspace")).toEqual([]);
    const admin = seedState();
    meAsAdmin(admin);
    await show(<EmailSettingsScreen />, { state: admin, server: withMail() });
    expect(words()).toContain("New agents get an address");
  });
});

describe("the workspace's own domain", () => {
  const open = (more?: (mail: Mail) => void) => show(<EmailDomainScreen />, { server: withMail(more, true) });

  test("typed, refused where its email already goes elsewhere, and the way out taken", async () => {
    let mail: Mail | undefined;
    const { state } = await open((m) => {
      mail = m;
      m.domain.refuse = emailDomainRefusals.hasEmail("example.com");
    });
    expect(words()).toContain("ada@agents.example.com");
    await type("Domain", "example.com");
    await press("Continue");
    expect(words()).toContain("Email for this domain already goes somewhere else.");
    if (mail) mail.domain.refuse = null;
    await press("Use agents.example.com");
    expect(asked(state, "emailDomain.add").at(-1)?.[1]).toBe("agents.example.com");
    expect(words()).toContain("Add these records for agents.example.com");
    expect(pressable("Copy all")).not.toBeNull();
    expect(pressable("Share the records")).not.toBeNull();
  });

  test("ready, it offers the move; in use, it only says so", async () => {
    const { state } = await open((m) => m.domain.show("ready"));
    await press(/^Move \d+ agents?$/);
    expect(asked(state, "emailDomain.use").at(-1)?.[1]).toBe(true);
    expect(pressable(/^Move/)).toBeNull();
    await press("Stop using it");
    expect(asked(state, "emailDomain.use").at(-1)?.[1]).toBe(false);
  });

  test("another mail server first: which record to remove", async () => {
    await open((m) => m.domain.show("conflict"));
    expect(words()).toMatch(/gets this domain's email first\. Remove its MX record\./);
  });

  test("broken shows what is missing, lost and expired start again", async () => {
    await open((m) => m.domain.show("broken"));
    expect(words()).toContain("example.org stopped working");
    expect(words()).not.toContain("Found");
    const { state } = await open((m) => m.domain.show("lost"));
    await press("Remove and add again");
    expect(asked(state, "emailDomain.remove")).toHaveLength(1);
    expect(asked(state, "emailDomain.add")).toHaveLength(1);
    await open((m) => m.domain.show("expired"));
    expect(pressable("Start again")).not.toBeNull();
  });
});

test("sending stopped for the workspace: the notice says it and opens the workspace's email", async () => {
  const kind = "mail_paused" as NotificationKind;
  const stopped = notification({ id: "n1", kind, actors: [], source: {}, latest: { reason: "bounce", percent: 6.2 } });
  const Title = () => useNoticeTitle(stopped).title;
  await show(<Title />);
  expect(words()).toContain("Agents can't send email for now: too many of their emails came back");
  expect(notificationHref(stopped)).toBe("/settings/email");
});
