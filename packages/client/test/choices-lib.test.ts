import { expect, test } from "bun:test";
import type { TFunction } from "i18next";
import { ApiError, NetworkError } from "../src/api/http";
import {
  answeredFirst,
  choiceLetter,
  choiceOfKey,
  choiceRefusal,
  choiceReplyLine,
  choiceReplyRows,
  choiceSummary,
  emptyDraft,
  moveStep,
  otherChoice,
  pickChoice,
} from "../src/lib/choices";

const Q = [
  { question: "Quando?", options: [{ label: "Hoje" }, { label: "Amanhã" }] },
  { question: "Quem revisa?", options: [{ label: "Ana" }, { label: "Theo" }, { label: "Ninguém" }] },
];

test("options are lettered, and a letter key picks one of them", () => {
  expect([0, 1, 5].map(choiceLetter)).toEqual(["A", "B", "F"]);
  expect(choiceOfKey("b", 3)).toBe(1);
  expect(choiceOfKey("C", 3)).toBe(2);
  expect(choiceOfKey("d", 3)).toBeNull();
  expect(choiceOfKey("Enter", 3)).toBeNull();
});

test("one question answers on the first pick", () => {
  expect(pickChoice(emptyDraft([Q[0] as (typeof Q)[0]]), 1).send).toEqual({ picks: [1] });
});

test("several: each pick moves on, Back and Next walk them, and the last open one sends them all", () => {
  let d = emptyDraft(Q);
  expect(moveStep(d, 1)).toBe(d);
  const first = pickChoice(d, 0);
  expect(first).toEqual({ draft: { step: 1, picks: [0, null], others: [null, null] }, send: null });
  d = moveStep(first.draft, -1);
  expect(d.step).toBe(0);
  const changed = pickChoice(d, 1);
  expect(changed).toEqual({ draft: { step: 1, picks: [1, null], others: [null, null] }, send: null });
  expect(pickChoice(changed.draft, 2).send).toEqual({ picks: [1, 2] });
});

test("Outra resposta: the pick past the last option, with what was written; picking an option again drops it", () => {
  const [when, who] = Q as [(typeof Q)[0], (typeof Q)[0]];
  expect(otherChoice(when)).toBe(2);
  expect(choiceOfKey("c", when.options.length + 1)).toBe(otherChoice(when));
  const wrote = pickChoice(emptyDraft(Q), otherChoice(when), "Na sexta, depois do deploy");
  expect(wrote.draft.others).toEqual(["Na sexta, depois do deploy", null]);
  expect(pickChoice(wrote.draft, 1).send).toEqual({ picks: [2, 1], others: ["Na sexta, depois do deploy", null] });
  // Back to the first question and a plain option this time: nothing written goes.
  const again = pickChoice(moveStep(pickChoice(wrote.draft, 1).draft, -1), 0);
  expect(again.send).toEqual({ picks: [0, 1] });
  expect(choiceSummary(Q, [2, otherChoice(who)], ["Na sexta, depois do deploy", "A Lia"])).toEqual([
    { question: "Quando?", letter: "C", label: "Na sexta, depois do deploy", written: true },
    { question: "Quem revisa?", letter: "D", label: "A Lia", written: true },
  ]);
});

test("the answered card and the compact reply", () => {
  expect(choiceSummary(Q, [1, 0])).toEqual([
    { question: "Quando?", letter: "B", label: "Amanhã" },
    { question: "Quem revisa?", letter: "A", label: "Ana" },
  ]);
  expect(choiceReplyLine("@dev Amanhã")).toBe("Amanhã");
  expect(choiceReplyLine("Amanhã")).toBe("Amanhã");
});

test("the reply's questions and answers apart, while its words still say them", () => {
  const answers = [
    { question: "Quando?", answer: "Amanhã" },
    { question: "Quem revisa?", answer: "Ana" },
  ];
  const meta = { choiceReply: { id: "c1", title: "Deploy", answers } };
  expect(choiceReplyRows("@dev Quando? Amanhã\nQuem revisa? Ana", meta)).toEqual(answers);
  // An older reply, words that no longer match, or a malformed pair: one line, as before.
  expect(choiceReplyRows("@dev Quando? Amanhã", { choiceReply: { id: "c1", title: "Deploy" } })).toBeNull();
  expect(choiceReplyRows("@dev Quando? Depois", meta)).toBeNull();
  expect(choiceReplyRows("Quando? 1", { choiceReply: { answers: [{ question: "Quando?", answer: 1 }] } })).toBeNull();
});

test("someone answering first is told apart from a failed pick", () => {
  expect(answeredFirst(new ApiError(409, "choices.answered", "x"))).toBe(true);
  expect(answeredFirst(new ApiError(500, "internal", "x"))).toBe(false);
  expect(answeredFirst(new Error("offline"))).toBe(false);
});

test("a pick that didn't go through says why when the server said it, and the card's own line only for a failure of ours", () => {
  const t = ((key: string, o?: Record<string, unknown>) =>
    o && Object.keys(o).length > 0 ? `${key} ${JSON.stringify(o)}` : key) as unknown as TFunction;
  const words = { failed: "card.failed", tooLongFix: "card.fix" };
  const say = (e: unknown) => choiceRefusal(t, "en", e, words);
  // The workspace on hold, a closed one, too many tries: the reason, never "try again".
  expect(say(new ApiError(403, "org.suspended", "This workspace is unavailable for now."))).not.toBe("card.failed");
  expect(say(new ApiError(429, "rate_limited", "Slow down"))).not.toBe("card.failed");
  // A refusal with no code the app knows still says the server's own words (or their kind), not the card's line.
  expect(say(new ApiError(400, "validation", "Pick an option or write an answer for each question"))).not.toBe(
    "card.failed",
  );
  // No answer at all: offline or the server out of reach.
  expect(say(new NetworkError(new Error("Failed to fetch")))).not.toBe("card.failed");
  // A written answer too long keeps its own fix.
  expect(say(new ApiError(400, "message.too_long", "Too long", { length: 9, max: 5 }))).toContain("card.fix");
  // Our failure, no code to go on: the card's line, which asks for another try.
  expect(say(new ApiError(500, "internal", "boom"))).toBe("card.failed");
  expect(say(new Error("boom"))).toBe("card.failed");
});
