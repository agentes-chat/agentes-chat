import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { consolidateItem, drainOutbox, postPersonMessage, retrieveForRun } from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

const ISSUE = "https://github.example.com/acme/api/issues/12";

describe("link, don't copy: a memory keeps the fact and where the rest lives", () => {
  test("remember keeps the link; search, expand and update_memory carry it; a secret in it is refused", async () => {
    let step = 0;
    let id = "";
    f = await setup({
      contextTools: true,
      reply: (req) => {
        step++;
        const saved = /as ([0-9a-f-]{36})/.exec(JSON.stringify(req.messages.at(-1)?.content));
        if (saved?.[1]) id = saved[1];
        const calls: Record<number, { name: string; input: Record<string, unknown> }> = {
          1: {
            name: "remember",
            input: { content: "The billing export bug is tracked in issue 12", key: "billing export bug", link: ISSUE },
          },
          2: { name: "search_context", input: { query: "billing export bug" } },
          3: { name: "expand", input: { item_id: id } },
          4: { name: "update_memory", input: { item_id: id, content: "The billing export bug (issue 12) is fixed" } },
          5: {
            name: "remember",
            input: {
              content: "The report lives in the shared doc",
              link: "https://docs.example.com/d?token=sk-ant-api03-zzzzzzzzzzzzzzzzzzzzzz",
            },
          },
        };
        const call = calls[step];
        return call ? { chunks: [], toolUses: [call] } : { chunks: ["done"] };
      },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: `@dev keep track of ${ISSUE}`,
    });
    await drainOutbox(f.db, f.handlers);
    const results = (await f.db.select().from(schema.agentRunSteps))
      .filter((s) => s.kind === "tool_result")
      .map((s) => s.data as { name: string; content: string; isError: boolean });
    expect(results.map((r) => [r.name, r.isError])).toEqual([
      ["remember", false],
      ["search_context", false],
      ["expand", false],
      ["update_memory", false],
      ["remember", true],
    ]);
    expect(results[1]?.content).toContain(`(source: ${ISSUE})`);
    expect(results[2]?.content).toContain(`The billing export bug is tracked in issue 12 (source: ${ISSUE})`);
    expect(results[4]?.content).toContain("credential");
    const current = (await f.db.select().from(schema.contextItems)).filter((i) => i.status === "active");
    expect(current.map((i) => [i.content, i.link])).toEqual([["The billing export bug (issue 12) is fixed", ISSUE]]);
  });

  test("a run's memory shows the link; the same fact saved again with a link adopts it", async () => {
    f = await setup();
    const save = (link?: string) =>
      consolidateItem(f.db, {
        orgId: f.org.id,
        kind: "fact",
        scopeType: "channel",
        scopeId: f.general.id,
        channelIds: [f.general.id],
        subject: "launch plan",
        content: "The launch plan is in the Drive file Launch plan",
        link,
      });
    const first = await save();
    expect(first.item.link).toBeNull();
    const again = await save("drive file 0f3c2a");
    expect(again).toMatchObject({ action: "merged", item: { id: first.item.id, link: "drive file 0f3c2a" } });
    await drainOutbox(f.db, f.handlers);
    const memory = await retrieveForRun(f.context, {
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      text: "where is the launch plan?",
    });
    expect(memory.text).toContain("Launch plan (source: drive file 0f3c2a)");
    const [row] = await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.id, first.item.id));
    expect(row?.link).toBe("drive file 0f3c2a");
  });
});
