import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { ApiClient, WorkspaceBoot } from "@agenteschat/client";
import { act, cleanup } from "@testing-library/react";
import { ATLAS_ID, createFakeApi, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

/*
 * What opening a page asks the server for, and in what order: the conversation's messages before anything a person
 * doesn't wait for, and each of the workspace's lists once.
 */

afterEach(cleanup);

/** The fake API with every read noted by name as it is asked, the messages and the first-screen read held until let go. */
function watched(state = seedState()) {
  const asked: string[] = [];
  const holds: Record<string, { open: () => void; wait: Promise<void> }> = {};
  for (const name of ["chat.messages", "orgs.boot"]) {
    let open = () => {};
    holds[name] = { wait: new Promise<void>((r) => (open = r)), open: () => open() };
  }
  const fake = createFakeApi(state);
  const ok = async (body: Promise<unknown>) => ({ status: 200, body: await body });
  const boot = async (orgId: string): Promise<WorkspaceBoot> => ({
    parts: {
      channels: { status: 200, body: { channels: await fake.chat.channels(orgId) } },
      dms: { status: 200, body: { dms: await fake.dms.list(orgId) } },
      agents: { status: 200, body: { agents: await fake.agents.list(orgId) } },
      formerAgents: { status: 200, body: { agents: await fake.agents.former(orgId) } },
      members: { status: 200, body: { members: await fake.orgs.members(orgId) } },
      roles: await ok(fake.roles.list(orgId)),
    },
  });
  const areas = { ...fake, orgs: { ...fake.orgs, boot } } as unknown as Record<string, Record<string, unknown>>;
  const api = new Proxy(areas, {
    get(target, area: string) {
      const part = target[area];
      if (!part || typeof part !== "object") return part;
      return new Proxy(part, {
        get(from, name: string) {
          const read = from[name];
          if (typeof read !== "function") return read;
          return (...args: unknown[]) => {
            const call = `${area}.${name}`;
            asked.push(call);
            const hold = holds[call];
            return hold ? hold.wait.then(() => read.apply(from, args)) : read.apply(from, args);
          };
        },
      });
    },
  }) as unknown as ApiClient;
  return { api, asked, answer: (name: string) => holds[name]?.open() };
}

/** What shows beside a conversation, never what a person opened it to read. */
const BESIDE = ["threads.inChannel", "agents.consultations", "chat.followUps", "artifacts.page"];
/** The reads of a workspace as it opens, `me` and what the server is aside. */
const ofWorkspace = (asked: string[]) => asked.filter((c) => !/^(account|system|auth)\./.test(c));

test("a channel opened by its address asks for its messages first, and for what shows beside them once they answer", async () => {
  const { api, asked, answer } = watched();
  await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api });
  expect(ofWorkspace(asked)[0]).toBe("chat.messages");
  expect(asked).toContain("orgs.boot");
  // The page is up and its own hooks have mounted: still nothing goes ahead of the messages.
  answer("orgs.boot");
  await settle(6);
  expect(asked.filter((c) => BESIDE.includes(c))).toEqual([]);
  answer("chat.messages");
  await settle(6);
  expect(BESIDE.filter((c) => !asked.includes(c))).toEqual([]);
});

test("a conversation kept from before shows at once, and what is beside it isn't held for the new read", async () => {
  const { api, asked, answer } = watched();
  answer("orgs.boot");
  const { services, router } = await renderApp(`/org/${ORG_ID}/home`, { api });
  services.queryClient.setQueryData(["org", ORG_ID, "channel", GENERAL_ID, "messages"], [], { updatedAt: 1 });
  const from = asked.length;
  await act(() =>
    router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: GENERAL_ID } }),
  );
  await settle(6);
  const opening = asked.slice(from);
  expect(opening).toContain("chat.messages");
  expect(BESIDE.filter((c) => !opening.includes(c))).toEqual([]);
});

test("a DM opened by its address asks for its messages as soon as it is known, before the names it waits to draw", async () => {
  const { api, asked, answer } = watched();
  await renderApp(`/org/${ORG_ID}/dm/agent/${ATLAS_ID}`, { api });
  await settle(6);
  expect(asked).toContain("dms.open");
  expect(asked).toContain("chat.messages");
  expect(asked.filter((c) => BESIDE.includes(c))).toEqual([]);
  answer("chat.messages");
  answer("orgs.boot");
  await settle(6);
  expect(BESIDE.filter((c) => !asked.includes(c))).toEqual([]);
});
