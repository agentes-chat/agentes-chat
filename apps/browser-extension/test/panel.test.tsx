import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";
import { type ChatPage, fakeBrowser, message, refusal, settled, until, waiting } from "./fake-browser";

setupDom();
let browser: ReturnType<typeof fakeBrowser>;
const start = (options?: Parameters<typeof fakeBrowser>[0]) => {
  browser = fakeBrowser(options);
  return browser.open();
};
afterEach(() => browser.close());

/** The panel with one request of an agent's on its card. */
const asked = async (request: Parameters<typeof waiting>[0]) => {
  const panel = await start({ chats: { nina: waiting(request) } });
  const card = await until(() => panel.el.querySelector(".card"), "the card");
  return { panel, card, decisions: () => browser.sent("POST chat/nina/decide") };
};

test("an email's card names everybody who gets it and its files, and holds its words as they leave", async () => {
  const { panel, card, decisions } = await asked({
    words: "Send an email to bia@example.com and 2 more",
    email: {
      to: ["bia@example.com"],
      cc: ["rui@example.com"],
      bcc: ["ana@example.com"],
      subject: "The proposal",
      body: "Hi Bia,\nit is [here](https://files.example.com/a).",
      files: [{ name: "proposal.pdf", size: 240_000 }],
    },
  });
  const values = [...card.querySelectorAll("dl > div")].map((row) => row.textContent);
  expect(values).toEqual(["Tobia@example.com", "Ccrui@example.com", "Bccana@example.com", "SubjectThe proposal"]);
  expect(card.textContent).toContain("Hi Bia,\nit is [here](https://files.example.com/a).");
  expect(card.textContent).toContain("proposal.pdf");
  await panel.press("Send");
  // The files' names were in front of whoever said yes.
  expect(decisions()).toEqual([{ approvalId: "ask", decision: "approve", files: true }]);
});

test("a command is on its card whole, and every other value it would run with by its name", async () => {
  const code = "cd ~/projects\nrm -rf old";
  const { card, panel, decisions } = await asked({
    words: "Run a command",
    code,
    rows: [{ label: "Folder", value: "/srv/shop" }],
  });
  expect(card.querySelector("pre")?.textContent).toBe(code);
  expect(card.querySelector("dl")?.textContent).toBe("Folder/srv/shop");
  await panel.press("Approve");
  expect(decisions()).toEqual([{ approvalId: "ask", decision: "approve" }]);
});

test("a click held on a page says which row it is in, what would be typed and where it leads", async () => {
  const { card } = await asked({
    words: "Confirm “Pay”",
    params: {
      snapshot: {
        site: "https://shop.example.com",
        link: "https://pay.example.com/invoice/3",
        value: "30",
        beside: "Invoice 3 $30",
      },
    },
  });
  for (const said of ["Invoice 3 $30", "30", "shop.example.com", "pay.example.com/invoice/3"])
    expect(card.textContent).toContain(said);
});

test("what has to be read in the app is approved there, and can be refused here", async () => {
  const { panel, card, decisions } = await asked({ words: "Run a command", inApp: true });
  expect(card.textContent).not.toContain("Approve");
  await panel.press("Open in the app");
  expect(browser.opened).toEqual(["https://app.example.com/org/org/dm/agent/nina"]);
  await panel.press("Refuse");
  expect(decisions()).toEqual([{ approvalId: "ask", decision: "refuse" }]);
});

test("a decision the server didn't take leaves the card waiting, with why, and it can be pressed again", async () => {
  const { panel, decisions } = await asked({ words: "Run a command" });
  let down = true;
  browser.on("POST chat/nina/decide", () => (down ? refusal(503) : undefined));
  await panel.press("Approve");
  await until(() => panel.text().includes("Didn’t work. Check your connection."), "why");
  expect(panel.text()).not.toContain("approved");
  down = false;
  await panel.press("Approve");
  await until(() => panel.text().includes("Run a command · approved"), "the decision");
  expect(decisions()).toHaveLength(2);
});

test("a request the server wants read whole goes on in the app", async () => {
  const { panel } = await asked({ words: "Run a command" });
  browser.on("POST chat/nina/decide", () => refusal(409, "Read all of it", "approval.read_first"));
  await panel.press("Approve");
  await until(() => panel.find("Open in the app"), "the way to the app");
  expect(panel.text()).toContain("Read it all in the app to approve.");
  expect(panel.find("Approve")).toBeUndefined();
});

test("a request decided meanwhile somewhere else shows what became of it", async () => {
  const { panel } = await asked({ words: "Run a command" });
  browser.on("POST chat/nina/decide", () => {
    for (const ask of browser.chats.nina?.approvals ?? []) ask.status = "refused";
    return refusal(409, "This request was already decided");
  });
  await panel.press("Approve");
  await until(() => panel.text().includes("Run a command · refused"), "what became of it");
  expect(panel.text()).not.toContain("Didn’t work");
  await settled();
});

test("a message that didn't go says so, and goes again with the same name, its file and its page", async () => {
  const panel = await start();
  let refused = true;
  browser.on("POST chat/nina", () => (refused ? refusal(403) : undefined));
  await panel.attach(new File(["one,two"], "orders.csv", { type: "text/csv" }));
  await panel.say("Check this");
  await until(() => panel.text().includes("Not sent. The app doesn’t allow it now."), "why");
  refused = false;
  await panel.press("Send again");
  await until(() => !panel.text().includes("Not sent"), "the message sent");
  const [first = {}, ...more] = browser.sent("POST chat/nina");
  expect(more).toEqual([first]);
  expect(first).toMatchObject({ body: "Check this", attachments: [expect.any(String)], pages: [{ title: "Orders" }] });
  // What was up already isn't sent up again.
  expect(browser.sent("POST chat/nina/files")).toHaveLength(1);
  expect(panel.text()).toContain("orders.csv");
});

test("why a message didn't go is what the server said, and the connection only when it is that", async () => {
  const panel = await start();
  const why = [
    [refusal(400), "The app refused it."],
    [refusal(404, "Agent not found"), "This agent isn’t allowed here anymore."],
    [refusal(429), "Wait a moment, that was too many at once."],
    [refusal(503), "Check your connection."],
  ] as const;
  for (const [answer, said] of why) {
    browser.on("POST chat/nina", () => answer);
    await panel.say("Hello");
    await until(() => panel.text().includes(`Not sent. ${said}`), said);
  }
});

test("a message the server has, though its answer was lost, shows once and as sent", async () => {
  const panel = await start();
  browser.on("POST chat/nina", ({ body, clientId }) => {
    const chat = browser.chats.nina as ChatPage;
    chat.messages.push(message("person", String(body), { clientId: String(clientId) }));
    return refusal(503);
  });
  await panel.say("Only once");
  await settled(200);
  expect(panel.text().split("Only once")).toHaveLength(2);
  expect(panel.text()).not.toContain("Not sent");
});

test("a connected browser the app refuses isn't told that its code expired", async () => {
  const panel = await start();
  await browser.state({ notice: "invalid" });
  expect(panel.text()).toContain("The app refused it.");
  expect(panel.text()).not.toContain("code");
});
