import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup } from "@testing-library/react";
import { codeSession } from "./code-session-fixture";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

test("the old code link opens session history and directs new work to chat", async () => {
  const state = seedState();
  state.codeWork = true;
  const api = createFakeApi(state);
  const session = codeSession({ title: "Corrigir pagamento" });
  api.code.list = async () => [session];
  await renderApp(`/org/${ORG_ID}/code`, { api });
  await settle(10);
  expect(screen().getByText(/T3 Code/)).toBeTruthy();
  expect(screen().queryByText("Nova sessão")).toBeNull();
  expect(
    screen()
      .getByRole("link", { name: /Corrigir pagamento/ })
      .getAttribute("href"),
  ).toContain(`/code/${session.id}`);
});
