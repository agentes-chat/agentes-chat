import { afterEach, describe, expect, test } from "bun:test";
import {
  addChannelMember,
  createChannel,
  createIssue,
  listRecents,
  markChannelRead,
  markThreadRead,
  openPersonAgentDm,
  openTaskConversation,
  postPersonMessage,
  removeChannelMember,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const deps = () => ({ db: f.db, pubsub: f.pubsub });

describe("Continuar de onde parou (GET …/recents)", () => {
  test("my places by my last action, a thread as its own place, a task's chat as the task", async () => {
    f = await setup();
    const root = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "Planilha de preços" });
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    await markChannelRead(f.db, f.owner.id, f.org.id, dm.id, later(5));
    await markThreadRead(deps(), f.owner.id, f.org.id, root.id, later(10));
    const issue = await createIssue(deps(), { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Revisar a página",
    });
    const chat = await openTaskConversation(f.db, { type: "person", userId: f.owner.id }, f.org.id, issue.id);
    await postPersonMessage(deps(), f.owner.id, f.org.id, chat.channelId, {
      body: "Começa hoje?",
      threadId: chat.rootId,
    });
    await markThreadRead(deps(), f.owner.id, f.org.id, chat.rootId, later(15));

    const places = await listRecents(f.db, f.owner.id, f.org.id);
    expect(places.map((p) => [p.kind, p.title])).toEqual([
      ["task", "Revisar a página"],
      ["thread", "Planilha de preços"],
      ["dm", null],
      ["channel", "general"],
    ]);
    expect(places[0]).toMatchObject({ issueNumber: issue.number, threadId: null, unread: false });
    expect(places[1]).toMatchObject({
      channelId: f.general.id,
      threadId: root.id,
      channelName: "general",
      did: "read",
    });
    expect(places[2]?.with).toEqual({ type: "agent", id: f.agent.id, name: f.agent.name });
    expect(places[3]).toMatchObject({ did: "wrote", lastMessage: { excerpt: "Planilha de preços", mine: true } });
  });

  test("someone else's message never moves a place, it only marks it unread", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const room = await createChannel(f.db, f.owner.id, f.org.id, { name: "vendas" });
    await addChannelMember(f.db, f.owner.id, f.org.id, room.id, { userId: bia.id });
    await markChannelRead(f.db, f.owner.id, f.org.id, room.id, new Date(Date.now() - 60 * 60_000));
    await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "Bom dia" });
    await postPersonMessage(deps(), bia.id, f.org.id, room.id, { body: "Fechei o contrato" });

    const places = await listRecents(f.db, f.owner.id, f.org.id);
    expect(places.map((p) => p.title)).toEqual(["general", "vendas"]);
    expect(places[1]).toMatchObject({ unread: true, lastMessage: { excerpt: "Fechei o contrato", mine: false } });
  });

  test("a channel I can't read any more drops out; nobody sees another one's places", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const room = await createChannel(f.db, f.owner.id, f.org.id, { name: "secreto", visibility: "private" });
    await addChannelMember(f.db, f.owner.id, f.org.id, room.id, { userId: bia.id });
    await postPersonMessage(deps(), bia.id, f.org.id, room.id, { body: "Só nós" });
    expect((await listRecents(f.db, bia.id, f.org.id)).map((p) => p.title)).toEqual(["secreto"]);
    expect((await listRecents(f.db, f.owner.id, f.org.id)).map((p) => p.title)).toEqual([]);

    await removeChannelMember(f.db, f.owner.id, f.org.id, room.id, { userId: bia.id });
    expect(await listRecents(f.db, bia.id, f.org.id)).toEqual([]);
  });

  test("a channel read while its thread is open beside it is the thread's visit", async () => {
    f = await setup();
    const root = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "Contas de outubro" });
    const room = await createChannel(f.db, f.owner.id, f.org.id, { name: "financeiro" });
    await markChannelRead(f.db, f.owner.id, f.org.id, room.id, later(20));
    await markThreadRead(deps(), f.owner.id, f.org.id, root.id, later(30));
    await markChannelRead(f.db, f.owner.id, f.org.id, f.general.id, later(31));

    const places = await listRecents(f.db, f.owner.id, f.org.id);
    expect(places.map((p) => [p.kind, p.title])).toEqual([
      ["thread", "Contas de outubro"],
      ["channel", "financeiro"],
    ]);
  });
});
