import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { ApiClient } from "@agenteschat/client";
import { ptBR } from "@agenteschat/i18n/pt-BR";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { renderApp, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(6);
};
const retries = (root: HTMLElement = document.body) =>
  within(root).queryAllByRole("button", { name: ptBR.common.retry });

/** The read fails until `mend()`. */
function broken(pick: (api: ApiClient) => Record<string, unknown>, method: string) {
  const state = seedState();
  state.voiceCalls = fakeVoiceCalls();
  const api = createFakeApi(state);
  const at = pick(api);
  const real = at[method];
  at[method] = async () => {
    throw new Error("offline");
  };
  return {
    api,
    mend: () => {
      at[method] = real;
    },
  };
}
const group = (name: keyof ApiClient) => (api: ApiClient) => api[name] as unknown as Record<string, unknown>;

describe("a read that failed says so with Try again, never an empty or endless screen", () => {
  test.each([
    ["Invitations", "settings/invites", "joinRequests", "list", null],
    ["Members", "settings/members", "orgs", "people", null],
    ["Roles", "settings/roles", "orgs", "people", null],
    ["Apps", "settings/connectors", "connectors", "list", null],
    ["Storage", "settings/storage", "storage", "get", null],
    ["Skills", "skills", "skills", "list", ptBR.skills.emptyTitle],
    ["the wiki home's most read", "wiki", "wiki", "reads", ptBR.wiki.topReadsEmpty],
    ["an agent's voices", `agents/${ADA_ID}?tab=settings&sec=calls`, "calls", "voices", null],
  ] as const)("%s", async (_, path, name, method, empty) => {
    const { api, mend } = broken(group(name), method);
    await renderApp(`/org/${ORG_ID}/${path}`, { api });
    await settle(10);
    expect(retries()).toHaveLength(1);
    if (empty) expect(document.body.textContent).not.toContain(empty);
    mend();
    await click(retries()[0] as HTMLElement);
    expect(retries()).toHaveLength(0);
  });
});
