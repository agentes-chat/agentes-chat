import type { ApiClient, Message } from "@agenteschat/client";
import type { FakeState } from "../../web/test/fake-api";
export function demoChannels(state: FakeState, at: string) {
  for (const layout of ["alerts", "forum"] as const) {
    const channelId = `demo-${layout}`;
    state.channels.push({
      id: channelId,
      name: layout,
      layout,
      topic: "Product team",
      visibility: "public",
      isMember: true,
      createdAt: at,
    });
    state.channelMembers[channelId] = [{ type: "person", id: "u-walter" }];
    for (const [index, title] of (layout === "alerts"
      ? ["Daily backup ready", "Queue latency above target", "Build failed"]
      : ["Invite a new teammate", "Export the weekly report", "Change event reminders"]
    ).entries()) {
      const key = `${channelId}-${index}`;
      const alert = {
        key,
        severity: ["info", "warning", "critical"][index],
        source: "Monitor",
        state: "firing",
        count: index + 1,
        firstAt: at,
        lastAt: at,
        occurredAt: at,
        externalUrl: null,
        history: [{ at, event: "fired", count: 1 }],
      };
      const forum = {
        title,
        tags: ["Workspace", `Team ${index + 1}`],
        priority: index === 2 ? "high" : "normal",
        status: "open",
        pinned: false,
        assigneeId: null,
        solutionId: null,
        templateId: null,
        fields: {},
      };
      state.messages.push({
        id: key,
        channelId,
        threadId: null,
        body: "Review this item with the product team.",
        author: { type: "person", id: "u-walter" },
        mentionedAgentIds: [],
        agentRunId: null,
        createdAt: at,
        meta: { forum, ...(layout === "alerts" ? { alert } : {}) },
      });
    }
  }
}
export function demoForums(api: ApiClient, state: FakeState) {
  let rules: Awaited<ReturnType<ReturnType<NonNullable<ApiClient["alerts"]>>["settings"]>> = {
    canManage: true,
    autoResolveInfo: false,
    agentRules: false,
    rules: [],
  };
  api.alerts = () => ({
    settings: async () => rules,
    save: async (patch) => {
      rules = { ...rules, ...patch };
      return rules;
    },
  });
  const settings = new Map<string, Awaited<ReturnType<ReturnType<NonNullable<ApiClient["forum"]>>["settings"]>>>();
  api.forum = (_, channel) => {
    const get = () =>
      settings.get(channel) ?? {
        canManage: true,
        layout: channel === "demo-alerts" ? ("alerts" as const) : ("forum" as const),
        tags: ["Workspace", ...Array.from({ length: 50 }, (_, i) => `Team ${i + 1}`)],
        templates: [{ id: "question", name: "Question", fields: [{ id: "device", label: "Device", required: false }] }],
        rules: [],
      };
    return {
      settings: async () => get(),
      save: async (patch) => {
        const next = { ...get(), ...patch };
        settings.set(channel, next);
        return next;
      },
      list: async () => ({ messages: state.messages.filter((m) => m.channelId === channel && m.meta?.forum) }),
      create: async (input) => {
        const m: Message = {
          id: `demo-post-${state.messages.length}`,
          channelId: channel,
          threadId: null,
          author: { type: "person", id: "u-walter" },
          body: input.content,
          mentionedAgentIds: [],
          agentRunId: null,
          createdAt: new Date().toISOString(),
          meta: {
            forum: {
              tags: [],
              priority: "normal",
              status: "open",
              pinned: false,
              assigneeId: null,
              solutionId: null,
              templateId: null,
              fields: {},
              ...input,
            },
          },
        };
        state.messages.unshift(m);
        return m;
      },
      patch: async (id, patch) => {
        const m = state.messages.find((m) => m.channelId === channel && m.id === id);
        if (!m) throw new Error("Missing fixture");
        m.meta = { ...m.meta, forum: { ...Object(m.meta?.forum), ...patch } };
        return { ...m };
      },
    };
  };
}
