import { expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import {
  ApiProvider,
  useAgentEmail,
  useAgentEmailMutations,
  useAgentEmailSettings,
  useWorkspaceEmail,
} from "@agenteschat/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createFakeApi, fakeAgentEmailOf, seedState } from "./fake-api";

const world = () => {
  const state = seedState();
  const api = createFakeApi(state);
  const fake = fakeAgentEmailOf.get(api);
  const orgId = state.me?.organizations[0]?.id ?? "";
  const agentId = state.agents[0]?.id ?? "";
  if (!fake) throw new Error("no fake");
  return { api, fake, orgId, agentId };
};

test("a server where agents have no email names none, and one that has it gives each an address", async () => {
  const { api, fake, orgId, agentId } = world();
  expect((await api.account.me())?.organizations[0]).not.toHaveProperty("agentMail");
  expect((await api.agents.list(orgId)).some((a) => a.email)).toBe(false);
  await expect(api.agentEmail?.list(orgId, agentId)).rejects.toMatchObject({ status: 404, code: "agent_mail.off" });
  fake.on();
  expect((await api.account.me())?.organizations[0]?.agentMail?.suffix).toBe("@acme.agents.example.com");
  expect((await api.agents.list(orgId))[0]?.email?.state).toBe("on");
  const made = await api.agents.create(orgId, { name: "Nina", handle: "nina", email: false });
  expect(made.email).toEqual({ address: "nina@acme.agents.example.com", state: "off" });
});

test("a switch changed in one place reads the same in the other", async () => {
  const { api, fake, orgId, agentId } = world();
  fake.on();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { result } = renderHook(
    () => ({
      list: useAgentEmail(orgId, agentId, { filter: "held" }),
      settings: useAgentEmailSettings(orgId, agentId),
      workspace: useWorkspaceEmail(orgId),
      save: useAgentEmailMutations(orgId),
    }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={qc}>
          <ApiProvider client={api}>{children}</ApiProvider>
        </QueryClientProvider>
      ),
    },
  );
  const inWorkspace = () => result.current.workspace.data?.agents.find((a) => a.agentId === agentId)?.enabled;
  await waitFor(() => expect(inWorkspace()).toBe(true));
  expect(result.current.list.data?.pages[0]?.counts).toEqual({ waiting: 0, held: 0 });

  await act(() => result.current.save.update.mutateAsync({ agentId, enabled: false }));
  await waitFor(() => expect(result.current.settings.data?.state).toBe("off"));
  await waitFor(() => expect(inWorkspace()).toBe(false));
  await act(() => result.current.save.updateWorkspace.mutateAsync({ agentIds: "all", enabled: true }));
  await waitFor(() => expect(result.current.settings.data?.state).toBe("on"));
});
