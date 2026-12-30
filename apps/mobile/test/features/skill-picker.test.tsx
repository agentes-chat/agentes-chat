import { expect, test } from "bun:test";
import type { AgentSkill } from "@agenteschat/client";
import { act } from "react";
import { ENG_ID, GENERAL_ID, seedDm } from "../../../web/test/fake-api";
import { draft, holdMessage, message, openChat, pass } from "../chat";
import { ADA_ID, agentFor, controls, field, on, press, seedState, settle, show, type } from "../render";

const { Composer } = await import("../../src/ui/Composer");
const { insertRef, refQuery } = await import("../../src/features/chat/mentions");
const { SkillPicker } = await import("../../src/features/chat/SkillPicker");
const { HoldMenu } = await import("../../src/features/chat/hold/HoldMenu");

const skill = (id: string, name: string, over: Partial<AgentSkill> = {}) =>
  ({
    id,
    name,
    title: null,
    summary: `What ${id} does`,
    description: "",
    ownerUserId: null,
    enabled: true,
    ...over,
  }) as AgentSkill;

test('"/" lists the skills the agent can use for me, and a tap starts the message with a request to use one', async () => {
  const listed = () => controls().filter((name) => name.startsWith("/"));
  const agents = [await agentFor(seedState(), ADA_ID)];
  await show(
    <Composer
      placeholder="Message"
      onSend={() => undefined}
      mentionAt={refQuery}
      insertMention={insertRef}
      mention={({ query, pick }) => <SkillPicker text={query} agents={agents} pick={pick} />}
    />,
    {
      server: (api) => {
        api.skills.forAgent = async () => [
          skill("team", "notes"),
          skill("mine", "notes", { ownerUserId: "u-walter", title: "My notes" }),
          skill("report", "report"),
          skill("off", "not-on", { enabled: false }),
          skill("other", "not-mine", { ownerUserId: "u-joao" }),
        ];
      },
    },
  );
  await act(async () => field("Message").focus());
  await type("Message", "/");
  await settle();
  expect(listed()).toEqual(["/notes, What mine does", "/report, What report does"]);
  await type("Message", "/no");
  expect(listed()).toEqual(["/notes, What mine does"]);
  await press("/notes");
  expect(field("Message").value).toBe("@ada use the skill “My notes” to ");
  expect(listed()).toEqual([]);
  // Only while the word is the whole message: a path or a sentence opens nothing.
  expect(refQuery("see /notes", 10)).toBeNull();
  expect(refQuery("/notes now", 10)).toBeNull();
  // The caret still in the name before it: whom to call, not what to ask.
  expect(refQuery("@at /notes", 3)).toEqual({ start: 0, query: "at" });
});

test("a conversation lists the skills of the agents that answer me in it, or of the one named before the slash", async () => {
  const state = seedState();
  const dm = seedDm(state, { type: "agent", id: ADA_ID });
  const card = () => on(on().getByLabelText("Skills"));
  const slash = async (channelId?: string, words = "/rep") => {
    await openChat({
      state,
      ...(channelId ? { channelId } : {}),
      server: (api) => {
        api.skills.forAgent = async (_org, id) => [
          skill(state.agents.find((a) => a.id === id)?.name ?? "", "report", { title: "Report" }),
        ];
      },
    });
    await act(async () => field(/^Message/).focus());
    await type(/^Message/, words);
    await pass();
    return controls().filter((name) => name.startsWith("/"));
  };
  expect(await slash(GENERAL_ID)).toEqual([]);
  expect(await slash(dm)).toEqual(["/report, What Ada does"]);
  await press("/report");
  expect(draft()).toBe("use the skill “Report” to ");
  // One agent in the channel: the request names them.
  state.channelMembers[GENERAL_ID]?.push({ type: "agent", id: ADA_ID });
  expect(await slash(GENERAL_ID)).toHaveLength(1);
  expect(card().queryByText("Ada")).toBeNull();
  await press("/report");
  expect(draft()).toBe("@ada use the skill “Report” to ");
  // Several: each one's under its name, and the request names whose it is.
  expect(await slash(ENG_ID)).toEqual(["/report, What Ada does", "/report, What Atlas does"]);
  expect(card().getByText("Ada")).toBeTruthy();
  expect(card().getByText("Atlas")).toBeTruthy();
  await press("/report, What Atlas does");
  expect(draft()).toBe("@atlas use the skill “Report” to ");
  // One named first: theirs alone, and the pick takes the whole field.
  expect(await slash(ENG_ID, "@Atlas /rep")).toEqual(["/report, What Atlas does"]);
  expect(card().queryByText("Atlas")).toBeNull();
  await press("/report");
  expect(draft()).toBe("@atlas use the skill “Report” to ");
  // Who answers only their owner is left out, named or not.
  const atlas = state.agents.find((a) => a.name === "Atlas");
  if (atlas) atlas.audience = { mode: "owner", userIds: [] };
  expect(await slash(ENG_ID)).toEqual(["/report, What Ada does"]);
  expect(await slash(ENG_ID, "@atlas /rep")).toEqual([]);
});

test("editing a message lists no skills: a pick would replace its words, and no agent reads an edit", async () => {
  const state = seedState();
  if (state.me) state.me.user.aiSharing = true;
  state.messages = [message({ body: "/rep", author: { type: "person", id: "u-walter" } })];
  await openChat({
    state,
    server: (api) => {
      api.skills.forAgent = async () => [skill("report", "report")];
    },
    over: <HoldMenu />,
  });
  await holdMessage("/rep");
  await press("Edit message");
  await pass();
  await act(async () => field("Editing message").focus());
  await type("Editing message", "/repo");
  await pass();
  expect(controls().filter((name) => name.startsWith("/report"))).toEqual([]);
});
