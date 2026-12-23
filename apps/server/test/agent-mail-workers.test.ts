import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createFakeMillionSend, createMemoryPubSub } from "@agenteschat/adapters";
import { type Database, schema } from "@agenteschat/db";
import { createTestDatabase, issuedBy } from "@agenteschat/db/testing";
import { setAgentMailServer } from "@agenteschat/engine";
import { createLogger } from "../src/logger";
import { startWorkers } from "../src/workers";

let db: Database;
let close: () => Promise<void>;
let network: { mockRestore: () => void };
beforeEach(async () => {
  ({ db, close } = await createTestDatabase());
  network = spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in tests"));
  const [org] = await db.insert(schema.organizations).values({ name: "Acme" }).returning();
  await db.insert(schema.agents).values({ orgId: org?.id ?? "", name: "Ada", handle: "ada", model: "auto" });
});
afterEach(async () => {
  setAgentMailServer(null);
  network.mockRestore();
  await close();
});

/** What the workers of a server that just started send to the database while `until` isn't so. */
const working = (agentMail: boolean, until: () => Promise<boolean>) =>
  issuedBy(async () => {
    const workers = startWorkers({
      db,
      handlers: {},
      pubsub: createMemoryPubSub(),
      agentMail: agentMail ? { webhookUrl: "https://app.example.com/api/webhooks/agent-mail" } : undefined,
      builtInDatabase: true,
      log: createLogger("error"),
    });
    try {
      for (let n = 0; n < 100 && !(await until()); n++) await Bun.sleep(50);
    } finally {
      workers.stop();
      // The looks under way end before the database closes.
      await Bun.sleep(200);
    }
  });
const swept = async (name: string) =>
  (await db.select().from(schema.serverTasks)).some((row) => row.name === `sweep:${name}`);

test("without AGENT_MAIL_* no worker reads or writes anything of agents' email", async () => {
  const issued = await working(false, () => swept("confidentialPrune"));
  expect(issued.length).toBeGreaterThan(10);
  expect(issued.filter((query) => /agent_addresses|agent_mail|mail_names/.test(query))).toEqual([]);
});

test("with them, the sweep gives the agents there before an address", async () => {
  setAgentMailServer(createFakeMillionSend().mail);
  await working(true, async () => (await db.select().from(schema.agentAddresses)).length > 0);
  const [address] = await db.select().from(schema.agentAddresses);
  expect(address?.address).toBe("ada@acme.agents.example.com");
});
