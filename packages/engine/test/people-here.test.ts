import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { type ModelRequest, systemText } from "@agenteschat/providers";
import {
  assignHandle,
  createAgent,
  createOrganization,
  drainOutbox,
  findMember,
  openPersonAgentDm,
  PEOPLE_IN_PROMPT,
  peopleHere,
  peoplePrompt,
  postPersonMessage,
} from "../src";
import { addMember, addUser, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/** A member with their @handle, as joining a workspace gives one. */
async function member(name: string) {
  const user = await addMember(f.db, f.org.id, "member", name);
  await assignHandle(f.db, f.org.id, user.id);
  return user;
}

const today = () => new Date().toISOString().slice(0, 10);

/** Débora writes to the agent in her DM with it. */
async function deboraWrites() {
  const debora = await member("Débora Souza");
  const dm = await openPersonAgentDm(f.db, f.org.id, debora.id, f.agent.id);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, debora.id, f.org.id, dm.id, {
    body: "o plano secreto de março",
  });
  await drainOutbox(f.db, f.handlers);
  return { debora, dm };
}

test("# People here: the workspace's people by name and handle, its DMs first and marked, nobody blocked or from elsewhere", async () => {
  f = await setup();
  await member("Bruno Reis");
  const blocked = await member("Caio Blocked");
  await f.db.update(schema.users).set({ blockedAt: new Date() }).where(eq(schema.users.id, blocked.id));
  const elsewhere = await addUser(f.db, "Zeca");
  await createOrganization(f.db, elsewhere.id, { name: "Outra" });
  await deboraWrites();

  const text = peoplePrompt(await peopleHere(f.db, f.org.id, f.agent.id));
  expect(text).toStartWith(
    `# People here\nPeople in this workspace: Débora Souza (@debora; your DM, last message ${today()}), ana (@ana), Bruno Reis (@bruno).\n`,
  );
  expect(text).toContain("Ask who only when more than one fits.");
  expect(text).not.toContain("Caio");
  expect(text).not.toContain("Zeca");
  // What was said in the DM never shows.
  expect(text).not.toContain("secreto");
  // Another agent has no DM with her.
  const other = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ops", handle: "ops", role: "", instructions: "", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  expect(peoplePrompt(await peopleHere(f.db, f.org.id, other.id))).not.toContain("your DM");
});

test("# People here past the cap: how many, its DMs kept in, and send_dm for the rest", async () => {
  f = await setup();
  for (let i = 0; i < PEOPLE_IN_PROMPT + 5; i++) await member(`Person ${i}`);
  await deboraWrites();
  const people = await peopleHere(f.db, f.org.id, f.agent.id);
  expect(people).toHaveLength(PEOPLE_IN_PROMPT);
  const text = peoplePrompt(people);
  expect(text).toContain(
    `${PEOPLE_IN_PROMPT} of the ${PEOPLE_IN_PROMPT + 7} people in this workspace, those you have a DM with first: Débora Souza (@debora; your DM`,
  );
  expect(text).toContain("`send_dm` finds anyone else by name.");
  expect(text).not.toContain("Person 19");
});

test("findMember: a first name's other spellings and a unique start find one person; several are all answered", async () => {
  f = await setup();
  const debora = await member("Débora Souza");
  const bruno = await member("Bruno Reis");
  await member("Ana Lima");
  const ctx = { db: f.db, orgId: f.org.id };
  const ids = async (who: string) => (await findMember(ctx, who)).map((p) => p.userId);

  // A silent final h, accents, a whole name spelled another way, a start of 4 letters or more.
  expect(await ids("Deborah")).toEqual([debora.id]);
  expect(await ids("debora")).toEqual([debora.id]);
  expect(await ids("Deborah Souza")).toEqual([debora.id]);
  expect(await ids("Debo")).toEqual([debora.id]);
  expect(await ids("Brunno")).toEqual([bruno.id]);
  // Too short a start is nobody.
  expect(await ids("Deb")).toEqual([]);
  // Doubled letters: "Anna" is the owner "ana" and Ana Lima, so both come back and the agent asks.
  expect(await ids("Anna")).toHaveLength(2);
  // A start two first names share: both.
  await member("Bruna Dias");
  expect(await ids("Brun")).toHaveLength(2);
  // A first name someone has as written wins over another's spelling of it.
  const deborah = await member("Deborah Lima");
  expect(await ids("Deborah")).toEqual([deborah.id]);
});

test("'before you contact her in her DM': with one DM partner, the agent finds who 'her' is in the prompt and writes to her", async () => {
  const requests: ModelRequest[] = [];
  f = await setup({
    askAgent: true,
    chatTools: true,
    reply: (req: ModelRequest) => {
      requests.push(req);
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) return { chunks: ["Feito."] };
      if (!last.includes("DM dela")) return { chunks: ["ok"] };
      // The scripted model: "her" is the one person the block marks as having a DM with it.
      const block = systemText(req.system).split("# People here\n")[1]?.split("\n")[0] ?? "";
      const partners = [...block.matchAll(/(?:: |, )([^,(]+) \(@[\w-]+; your DM/g)].map((m) => m[1]);
      if (partners.length !== 1) return { chunks: ["Quem?"] };
      return {
        chunks: [],
        toolUses: [{ name: "send_dm", input: { person: partners[0], text: "Oi! Vamos pensar juntos no plano?" } }],
      };
    },
  });
  await member("Bruno Reis");
  const { dm } = await deboraWrites();
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev antes de falar com ela na DM dela, pensa comigo no plano e manda um oi",
  });
  await drainOutbox(f.db, f.handlers);

  const sent = await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, dm.id));
  expect(sent.map((m) => m.body)).toContain("Oi! Vamos pensar juntos no plano?");
});
