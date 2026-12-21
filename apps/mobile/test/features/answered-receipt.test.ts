import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { translator } from "./fixtures";

const src = (file: string) => readFileSync(new URL(`../../src/features/${file}`, import.meta.url), "utf8");

test("an answered question folds to one line in a conversation; a tap opens it, its chevron folds it", () => {
  const asks = src("chat/asks.tsx");
  // Only decided, only in a conversation, and until this reader opens it.
  expect(asks).toContain("const receipted = Boolean(receipt && answer && inRow);");
  expect(asks).toContain("if (receipted && !unfolded && answer && receipt)");
  expect(asks).toContain("accessibilityState={{ expanded: false }}");
  expect(asks).toMatch(/icon="down"\s+small\s+label=\{t\("choices\.fold"\)\}/);
  // The question card folds to how it ended; a card of several questions to how many were answered.
  expect(src("chat/cards.tsx")).toContain("receipt={words}");
  const choices = src("blocks/ChoicesCard.tsx");
  expect(choices).toContain('t("choices.receiptBy", { name: by, count: questions.length })');
  expect(choices).toContain('t("choices.receipt", { count: questions.length })');
});

test("the receipt's words count the questions in each language", async () => {
  const en = await translator("en");
  expect(en("choices.receipt", { count: 3 })).toBe("You answered 3 questions");
  expect(en("choices.receiptBy", { name: "Ana", count: 2 })).toBe("Ana answered 2 questions");
  const pt = await translator("pt-BR");
  expect(pt("choices.receipt", { count: 3 })).toBe("Você respondeu 3 perguntas");
});

test("the right hand says what it is where people meet it, and its name and @ read only", () => {
  expect(src("right-hand/Intro.tsx")).toContain('t("rightHand.intro.who")');
  const members = src("chat/ChannelMembers.tsx");
  expect(members).toContain('sub={t("channelMembers.rightHand", { handle: rightRow.handle })}');
  const edit = src("agents/AgentEditScreen.tsx");
  expect(edit).toContain('if (rightHand) fields.delete("name");');
  expect(edit).toContain('readOnly(t("agent.handleLabel"), `@');
});
