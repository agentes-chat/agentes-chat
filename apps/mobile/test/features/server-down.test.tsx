import { afterEach, expect, jest, test } from "bun:test";
import { keys } from "@agenteschat/client";
import { useQueryClient } from "@tanstack/react-query";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { controls, field, press, pressable, settle, show, type } from "../render";

const { ChatsScreen } = await import("../../src/features/chats/ChatsScreen");
const { RETRY_EVERY_MS, ServerDownPanel, useServerDown } = await import("../../src/features/server/ServerDown");

afterEach(() => {
  jest.useRealTimers();
});

/** The app's gate over a server that stops answering: what it says of it, and the tries still with no answer. */
async function outage() {
  const server = { out: false, tries: [] as (() => void)[] };
  let forget = () => {};
  let again = () => {};
  function Gate() {
    const queries = useQueryClient();
    forget = () => void queries.resetQueries({ queryKey: keys.me });
    const down = useServerDown(true);
    again = () => down?.retry();
    return down ? <ServerDownPanel down={down} /> : null;
  }
  await show(<Gate />, {
    server: ({ account }) => {
      const { me } = account;
      account.me = () =>
        server.out ? new Promise((_, no) => server.tries.push(() => no(new Error("fetch failed: no answer")))) : me();
    },
  });
  server.out = true;
  await act(async () => forget());
  return {
    server,
    again: () => act(async () => again()),
    fails: () =>
      act(async () => {
        for (const fail of server.tries.splice(0)) fail();
      }),
  };
}

test("the notice stays through every new try, with the address being typed over it, until the server answers", async () => {
  const { server, again, fails } = await outage();
  expect(pressable("Try now")).toBeNull();
  await fails();
  await settle();
  await press("Change server");
  await type("Server address", "agentes.example.com");
  for (let i = 0; i < 2; i++) {
    await again();
    expect(field("Server address").value).toBe("agentes.example.com");
    await fails();
    await settle();
    expect(field("Server address").value).toBe("agentes.example.com");
  }
  server.out = false;
  await again();
  await settle();
  expect(pressable("Use this server")).toBeNull();
});

test("so does Conversas' own, with nothing to show yet, and its rows take its place once they come", async () => {
  const tries: { no: () => void; yes: () => void }[] = [];
  const answers = (how: "no" | "yes") =>
    act(async () => {
      for (const one of tries.splice(0)) one[how]();
    });
  await show(<ChatsScreen />, {
    server: ({ chat }) => {
      const { channels } = chat;
      chat.channels = (orgId) =>
        new Promise((yes, no) =>
          tries.push({ no: () => no(new Error("fetch failed: no answer")), yes: () => yes(channels(orgId)) }),
        );
    },
  });
  await answers("no");
  await settle();
  await press("Try now");
  expect(controls()).toContain("Try now (off)");
  await answers("yes");
  await settle();
  expect(controls().filter((name) => name.startsWith("Try now"))).toEqual([]);
  expect(controls().some((name) => name.startsWith("eng, "))).toBe(true);
});

test("it asks again on its own once its wait is over, and a try by hand starts that wait over", async () => {
  const pass = (ms: number) => act(async () => void jest.advanceTimersByTime(ms));
  const { server, again, fails } = await outage();
  jest.useFakeTimers();
  await fails();
  await pass(RETRY_EVERY_MS - 1000);
  await again();
  await fails();
  await pass(RETRY_EVERY_MS - 1);
  expect(server.tries).toHaveLength(0);
  await pass(1);
  expect(server.tries).toHaveLength(1);
});
