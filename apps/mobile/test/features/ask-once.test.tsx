import { describe, expect, test } from "bun:test";
import { ApiError } from "@agenteschat/client";
import { act, fireEvent } from "../../../../packages/ui/node_modules/@testing-library/react";
import { GENERAL_ID, meWithRole, seedDm } from "../../../web/test/fake-api";
import { attach, draft, holdUploads, live, lockTake, openChat, pass, record, say, withVoice } from "../chat";
import { audio } from "../native";
import {
  ADA_ID,
  ATLAS_ID,
  asked,
  type FakeState,
  field,
  ORG_ID,
  press,
  pressable,
  seedState,
  type,
  words,
} from "../render";

const OFFER = "Atlas isn't in the channel.";
const ONCE = "Atlas will answer this message only.";
const FIELD = /^(Message|Reply)/;
// A made-up key with a real one's shape, joined as the test runs so secret scanners don't read it as real.
const KEY = ["sk", "ant", "api03", "thisIsAMadeUpKeyForTestsOnly0000"].join("-");

const posts = (state: FakeState) => asked(state, "chat.post").map((args) => args[2] as Record<string, unknown>);

/** #general, where no agent is, on a server that knows "Ask once". */
function world() {
  const state = seedState();
  if (state.me) state.me.user.aiSharing = true;
  return state;
}
/** Picks Atlas from the "@" list. */
async function pick() {
  const box = field(FIELD);
  await act(async () => box.focus());
  await type(FIELD, "@atl");
  // The phone tells where the caret went after the words.
  await act(async () => void fireEvent.select(box));
  await press("Atlas, @atlas");
  await pass();
}
async function mention(state: FakeState, props: Parameters<typeof openChat>[0] = {}) {
  await openChat({ state, channelId: GENERAL_ID, ...props });
  await pick();
}

describe("an agent named from outside the channel", () => {
  test("is asked once: with that message, and no later one", async () => {
    const state = world();
    await mention(state);
    expect(words()).toContain(OFFER);
    await press("Ask once");
    expect(words()).toContain(ONCE);
    expect(posts(state)).toEqual([]);
    await say("@atlas why is it slow?");
    expect(posts(state)).toMatchObject([{ body: "@atlas why is it slow?", askOnce: [ATLAS_ID] }]);
    expect(words()).not.toContain(ONCE);
    await say("@atlas and now?");
    expect(posts(state)[1]).not.toHaveProperty("askOnce");
  });

  test("Cancel takes it back, and it goes with their name", async () => {
    const state = world();
    await mention(state);
    await press("Ask once");
    await press("Cancel");
    expect(words()).toContain(OFFER);
    await press("Ask once");
    await type(FIELD, "hello");
    expect(words()).not.toContain(ONCE);
    await say("hello");
    expect(posts(state)[0]).not.toHaveProperty("askOnce");
  });

  test("Not now leaves the words and no line", async () => {
    const state = world();
    await mention(state);
    await press("Not now");
    expect(words()).not.toContain(OFFER);
    expect(draft()).toBe("@atlas ");
  });

  test("Add to channel adds them, and the line goes", async () => {
    const state = world();
    await mention(state);
    await press("Add to channel");
    await pass();
    expect(asked(state, "chat.addMember")).toEqual([[ORG_ID, GENERAL_ID, { agentId: ATLAS_ID }]]);
    expect(words()).not.toContain(OFFER);
  });

  test("the ask goes with files, and with words a key held back", async () => {
    let uploads: ReturnType<typeof holdUploads> = [];
    const state = world();
    await mention(state, { server: (api) => (uploads = holdUploads(api)) });
    await press("Ask once");
    await attach("notes.txt");
    await say(`@atlas read this ${KEY}`);
    await press("More options");
    await press("Send anyway");
    await pass();
    await uploads[0]?.up();
    await pass();
    expect(posts(state)).toMatchObject([{ askOnce: [ATLAS_ID], attachments: [expect.any(String)] }]);
  });

  test("words that come back to be changed ask the same agent again", async () => {
    const state = world();
    await mention(state);
    await press("Ask once");
    state.failPosts = new ApiError(413, "message.too_long", "Too long");
    await say("@atlas read all of this");
    expect(draft()).toBe("");
    state.failPosts = false;
    await press("Edit");
    await pass();
    expect(draft()).toBe("@atlas read all of this");
    expect(words()).toContain(ONCE);
    await press("Send");
    await pass();
    expect(posts(state).at(-1)).toMatchObject({ askOnce: [ATLAS_ID] });
  });

  test("other words that come back leave the ask of the ones being written", async () => {
    const state = world();
    await openChat({ state, channelId: GENERAL_ID });
    state.failPosts = new ApiError(413, "message.too_long", "Too long");
    await say("the numbers of the week");
    state.failPosts = false;
    await pick();
    await press("Ask once");
    await press("Edit");
    await pass();
    expect(draft()).toBe("the numbers of the week\n\n@atlas ");
    expect(words()).toContain(ONCE);
    await press("Send");
    await pass();
    expect(posts(state).at(-1)).toMatchObject({ askOnce: [ATLAS_ID] });
  });

  test("once somebody else added them, there is nothing to ask", async () => {
    const state = world();
    await mention(state);
    state.channelMembers[GENERAL_ID]?.push({ type: "agent", id: ATLAS_ID });
    await live(GENERAL_ID, {
      type: "channel.member_added",
      channelId: GENERAL_ID,
      member: { type: "agent", id: ATLAS_ID },
    });
    expect(words()).not.toContain(OFFER);
  });

  test("beside a recording there is no Ask once, which a voice message can't carry", async () => {
    const state = world();
    await withVoice({ state, channelId: GENERAL_ID });
    Object.assign(audio, { ms: 3000, joins: true });
    await record();
    await lockTake();
    await press("Pause");
    await pass();
    await pick();
    expect(words()).toContain(OFFER);
    expect(pressable("Add to channel")).not.toBeNull();
    expect(pressable("Ask once")).toBeNull();
  });

  test("who can't add them may only ask an admin, once", async () => {
    const state = world();
    meWithRole(state, ["post", "talk_to_agents"]);
    await mention(state);
    expect(pressable("Ask once")).toBeNull();
    expect(pressable("Add to channel")).toBeNull();
    await press("Ask an admin");
    await pass();
    expect(asked(state, "notifications.askAdmins")).toHaveLength(1);
    expect(words()).toContain("Sent to whoever can do it.");
  });

  test("a server from before Ask once offers only to add them", async () => {
    const state = world();
    if (state.me) state.me.user.aiSharing = undefined;
    await mention(state);
    expect(pressable("Ask once")).toBeNull();
    expect(pressable("Add to channel")).not.toBeNull();
  });

  test("a refused add says why and keeps the line", async () => {
    const state = world();
    await mention(state, {
      server: (api) => {
        api.chat.addMember = async () => {
          throw new ApiError(429, "rate_limited", "Slow down");
        };
      },
    });
    await press("Add to channel");
    await pass();
    expect(words()).toContain(OFFER);
  });

  test("a direct conversation offers nothing", async () => {
    const state = world();
    const dm = seedDm(state, { type: "agent", id: ADA_ID });
    await mention(state, { channelId: dm });
    expect(words()).not.toContain(OFFER);
  });
});
