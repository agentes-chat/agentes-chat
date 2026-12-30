import { afterAll, expect, test } from "bun:test";
import { keys, type Me } from "@agenteschat/client";
import { press, saved, seedState, settle, show, tell, words } from "../render";

const { ChatsScreen } = await import("../../src/features/chats/ChatsScreen");
const { LanguagePage } = await import("../../src/features/me/PreferencePages");
const { rememberLocale, setLocale } = await import("../../src/providers/i18n");
afterAll(() => {
  rememberLocale("auto", false);
  setLocale("en");
});

test("a language picked on another device shows as the app opens, over the one this phone kept", async () => {
  const state = seedState();
  const { client } = await show(<ChatsScreen />, { state });
  expect(words()).toContain("Unread");
  // A minute later, away from the phone.
  client.setQueryData<Me | null>(keys.me, (me) => me, { updatedAt: Date.now() - 60_000 });
  await saved(client);
  if (state.me) state.me.user = { ...state.me.user, locale: "pt-BR", localeAuto: false };
  await show(<ChatsScreen />, { state, kept: true });
  expect(words()).toContain("Não lidas");
});

test("a language picked here while the app still opens stays, though the answer it waited for is from before", async () => {
  rememberLocale("en", false);
  setLocale("en");
  const state = seedState();
  const { client } = await show(<LanguagePage />, { state });
  client.setQueryData<Me | null>(keys.me, (me) => me, { updatedAt: Date.now() - 60_000 });
  await saved(client);
  let answers = () => {};
  const slow = new Promise<void>((done) => {
    answers = done;
  });
  await show(<LanguagePage />, {
    state,
    kept: true,
    server: ({ account }) => {
      const { me } = account;
      account.me = async () => {
        const before = structuredClone(await me());
        await slow;
        return before;
      };
    },
  });
  await press("Português (Brasil)");
  await tell(answers);
  await settle();
  expect(words()).toContain("Idioma");
});
