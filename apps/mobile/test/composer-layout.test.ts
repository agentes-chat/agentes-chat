import { expect, test } from "bun:test";
import { composerLayout, hintIsCut, hintWords, noteHint, recordingHintInset } from "../src/ui/composer-layout";

test("soft wraps move the controls below the text without changing the measured width", () => {
  for (const [inset, button] of [
    [8, 36],
    [6, 40],
  ] as const) {
    const inline = composerLayout("message", false, true, inset, button, 8);
    expect(inline).toEqual({ stacked: false, left: inset + button + 8, right: inset + button + 8 });
    expect(composerLayout("message", true, true, inset, button, 8)).toEqual({ ...inline, stacked: true });
  }
});

test("a hard break expands immediately and clearing restores the compact field", () => {
  expect(composerLayout("one\n", false, false, 8, 36, 8)).toEqual({ stacked: true, left: 16, right: 52 });
  for (const empty of ["", " \n"]) expect(composerLayout(empty, true, true, 8, 36, 8).stacked).toBe(false);
});

test("the hint says who the message goes to, unless that would be cut or the type is very large", () => {
  const whole = "Mensagem para Luma";
  expect(hintWords(whole, "Mensagem", { large: false, cut: false })).toBe(whole);
  expect(hintWords(whole, "Mensagem", { large: true, cut: false })).toBe("Mensagem");
  expect(hintWords(whole, "Mensagem", { large: false, cut: true })).toBe("Mensagem");
  expect(hintWords(whole, null, { large: true, cut: true })).toBe(whole);
});

test("a hint that took a second line is remembered as cut, and one that fit is not", () => {
  expect(noteHint("Mensagem em ideias", 1)).toBe(false);
  expect(hintIsCut("Mensagem em ideias")).toBe(false);
  expect(noteHint("Mensagem em fornecedores-de-embalagem", 2)).toBe(true);
  expect(hintIsCut("Mensagem em fornecedores-de-embalagem")).toBe(true);
});

test("only a held recording on glass can put the hints over the field's last line, clear of the waveform", () => {
  const held = { glass: true, holding: true, tray: true };
  expect(recordingHintInset(52, held)).toEqual({ bottom: 52 });
  expect(recordingHintInset(52, { ...held, tray: false })).toBeNull();
  expect(recordingHintInset(52, { ...held, holding: false })).toBeNull();
  expect(recordingHintInset(52, { ...held, glass: false })).toBeNull();
});
