import { afterEach, expect, jest, test } from "bun:test";
import { keys } from "@agenteschat/client";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { act, fireEvent } from "../../../../packages/ui/node_modules/@testing-library/react";
import { controls, field, press, pressable, settle, show, toPress, type, words } from "../render";

const { ChatsScreen } = await import("../../src/features/chats/ChatsScreen");
const { RETRY_EVERY_MS, ServerDownPanel, useServerDown } = await import("../../src/features/server/ServerDown");

const { fetch } = globalThis;
afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = fetch;
});
const pass = (ms: number) => act(async () => void jest.advanceTimersByTime(ms));

/** The app's gate over a server that stops answering: what it says of it, and the tries still with no answer. */
async function outage() {
  const server = { out: false, tries: [] as (() => void)[], asked: 0 };
  let forget = () => {};
  let again = () => {};
  let last = () => {};
  function Gate() {
    const queries = useQueryClient();
    forget = () => void queries.resetQueries({ queryKey: keys.me });
    const down = useServerDown(true);
    again = () => down?.retry();
    if (down) last = down.retry;
    return down ? <ServerDownPanel down={down} /> : null;
  }
  await show(<Gate />, {
    server: ({ account }) => {
      const { me } = account;
      account.me = () => {
        server.asked++;
        if (!server.out) return me();
        return new Promise((_, no) => server.tries.push(() => no(new Error("fetch failed: no answer"))));
      };
    },
  });
  server.out = true;
  await act(async () => forget());
  return {
    server,
    again: () => act(async () => again()),
    /** As a finger still on the button that is on its way out. */
    late: () => act(async () => last()),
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

/** Conversas with nothing kept on the phone, each request for its channels waiting to be answered. */
async function conversas() {
  const tries: { no: () => void; yes: () => void }[] = [];
  let open = (_: boolean) => {};
  function Home() {
    const [there, setThere] = useState(true);
    open = setThere;
    return there ? <ChatsScreen /> : null;
  }
  await show(<Home />, {
    server: ({ chat }) => {
      const { channels } = chat;
      chat.channels = (orgId) =>
        new Promise((yes, no) =>
          tries.push({ no: () => no(new Error("fetch failed: no answer")), yes: () => yes(channels(orgId)) }),
        );
    },
  });
  return {
    tries,
    answers: (how: "no" | "yes") =>
      act(async () => {
        for (const one of tries.splice(0)) one[how]();
      }),
    open: (there: boolean) => act(async () => open(there)),
  };
}
/** Whether it says the server didn't answer. */
const saysDown = () => controls().some((name) => name.startsWith("Try now"));

test("so does Conversas' own, with nothing to show yet, and its rows take its place once they come", async () => {
  const { answers } = await conversas();
  await answers("no");
  await settle();
  await press("Try now");
  expect(controls()).toContain("Try now (off)");
  await answers("yes");
  await settle();
  expect(saysDown()).toBe(false);
  expect(controls().some((name) => name.startsWith("eng, "))).toBe(true);
});

test("Conversas waits as long after a try by hand, and says what is wrong by each try", async () => {
  const { tries, answers } = await conversas();
  jest.useFakeTimers();
  await answers("no");
  await pass(1);
  expect(words()).toContain("didn't answer");
  await pass(RETRY_EVERY_MS - 1000);
  await act(async () => {
    const button = toPress("Try now");
    fireEvent.mouseDown(button);
    fireEvent.mouseUp(button);
    fireEvent.click(button);
  });
  await answers("no");
  await pass(RETRY_EVERY_MS - 100);
  expect(tries).toHaveLength(0);
  // The server is back, and its conversations still don't load.
  globalThis.fetch = Object.assign(async () => Response.json({ name: "agentes.chat", api: 1 }), {
    preconnect: () => {},
  });
  await pass(100);
  expect(tries).toHaveLength(1);
  await answers("no");
  await pass(1);
  expect(words()).toContain("answered, but your chats didn't load");
});

test("an outage that is over is not said again by the first look at Conversas after it", async () => {
  const { answers, open } = await conversas();
  await answers("no");
  await settle();
  expect(saysDown()).toBe(true);
  await open(false);
  await open(true);
  await settle();
  expect(saysDown()).toBe(false);
  await answers("no");
  await settle();
  expect(saysDown()).toBe(true);
});

test("once the server answers, a last try from a finger still on the button is the last", async () => {
  const { server, again, fails, late } = await outage();
  await fails();
  await settle();
  server.out = false;
  await again();
  await settle();
  jest.useFakeTimers();
  await late();
  const asked = server.asked;
  await pass(RETRY_EVERY_MS);
  await pass(RETRY_EVERY_MS);
  expect(server.asked).toBe(asked);
});

test("it asks again on its own once its wait is over, and a try by hand starts that wait over", async () => {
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
