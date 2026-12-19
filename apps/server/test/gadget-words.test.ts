import { expect, test } from "bun:test";
import { freshReactions, mediaWords, noAiWords, turnTimings } from "../src/realtime/gadgets";

test("an agent that can think says nothing under its face", () => {
  expect(noAiWords({ state: "ready" }, "claude-sonnet-5-5")).toBeNull();
});

test("with no AI, the gadget says why in the app's own words, and what to do in a line", () => {
  expect(noAiWords({ state: "no_ai", reason: "no_computer" }, "m")).toEqual({
    short: "Sem computador · conecte no app",
    full: "Ainda não consigo responder: minha IA precisa de um computador e não tenho nenhum.",
  });
  expect(noAiWords({ state: "no_ai", reason: "not_signed_in", own: "claude_code" }, "m")?.full).toBe(
    "Ainda não consigo responder: o Claude Code está sem login no meu computador.",
  );
  // A cause the apps word only for the right hand still says the agent has no AI.
  expect(noAiWords({ state: "no_ai" }, "m")).toEqual({
    short: "Sem IA · conecte uma no app",
    full: "Ainda não consigo responder: não tenho uma IA conectada.",
  });
});

test("the gadget shows the agent's own reactions once, never someone else's", () => {
  const reactions = [
    { reaction: "👍", count: 2, userIds: ["u1"], agentIds: ["a1"] },
    { reaction: "🎉", count: 1, userIds: ["u1"], agentIds: [] },
    { reaction: "✅", count: 1, userIds: [], agentIds: ["a2"] },
  ];
  const seen = new Set<string>();
  expect(freshReactions(reactions, "a1", "m1", seen)).toEqual(["👍"]);
  seen.add("m1:👍");
  // A person reacting too sends the list again: what was shown stays shown once.
  expect(freshReactions(reactions, "a1", "m1", seen)).toEqual([]);
  expect(freshReactions(reactions, "a1", "m2", seen)).toEqual(["👍"]);
});

test("a sticker an agent sends reaches the gadget as its mood with a short line, a GIF as its title", () => {
  const sticker = { media: { kind: "sticker", agentId: "a1", mood: "celebrate" } };
  expect(mediaWords(sticker, "")).toEqual({ text: "Mandou uma figurinha", sticker: "celebrate" });
  // Words that come with it are the line, and the mood stays.
  expect(mediaWords(sticker, "Terminei! **Tudo pronto**")).toEqual({
    text: "Terminei! Tudo pronto",
    sticker: "celebrate",
  });
  const gif = { media: { kind: "gif", provider: "giphy", id: "g1", title: "Dancing cat", width: 2, height: 1 } };
  expect(mediaWords(gif, "")).toEqual({ text: "Mandou um GIF: Dancing cat" });
  expect(mediaWords({ media: { kind: "gif", id: "g2" } }, "")).toEqual({ text: "Mandou um GIF" });
  // A plain message, or a sticker of a mood nobody knows, is no media.
  expect(mediaWords(null, "oi")).toBeNull();
  expect(mediaWords({ media: { kind: "sticker", agentId: "a1", mood: "nope" } }, "")).toBeNull();
});

test("a turn's timings count from the button's release, and leave out a step that did not happen", () => {
  const turn = { endAt: 1000, acceptedAt: 1060, heardAt: 1900, thinkAt: 1910 };
  expect(turnTimings(turn, 3500, { firstAt: 4200, endAt: 4800 })).toEqual({
    acceptedMs: 60,
    heardMs: 900,
    thinkMs: 910,
    textMs: 2500,
    firstAudioMs: 3200,
    endMs: 3800,
  });
  // Text only (the gadget's voice is off, or no voice is set up): it ends with the text.
  expect(turnTimings({ endAt: 1000, acceptedAt: 1050 }, 2000)).toEqual({ acceptedMs: 50, textMs: 1000, endMs: 1000 });
});
