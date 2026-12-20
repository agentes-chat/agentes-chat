import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup } from "@testing-library/react";
import { codeSession } from "./code-session-fixture";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

async function showCode(withSession: boolean) {
  const state = seedState();
  state.codeWork = true;
  const api = createFakeApi(state);
  const session = codeSession({ title: "Corrigir pagamento" });
  api.code.list = async () => (withSession ? [session] : []);
  await renderApp(`/org/${ORG_ID}/code`, { api });
  await settle(10);
  const notice = screen().getByText("O modo Código será descontinuado.").closest('[role="status"]');
  expect(notice?.textContent).toContain("seu agente no chat");
  expect(notice?.textContent).toContain("T3 Code ou o Orca na thread");
  expect(screen().queryByText("Nova sessão")).toBeNull();
  return session;
}

test("Code explains its replacement even before the first session", async () => {
  await showCode(false);
  expect(screen().queryByRole("link", { name: /Corrigir pagamento/ })).toBeNull();
});

test("the retirement notice leaves existing sessions accessible", async () => {
  const session = await showCode(true);
  expect(
    screen()
      .getByRole("link", { name: /Corrigir pagamento/ })
      .getAttribute("href"),
  ).toContain(`/code/${session.id}`);
});
