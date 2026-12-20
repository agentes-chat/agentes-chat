import { describe, expect, test } from "bun:test";
import { dropSquashedEcho } from "../src/executor";
import { dropRestated } from "../src/format";
import { opensWith } from "../src/jobs";

describe("a computer brain's answer with a squashed echo", () => {
  test("the copy of its first words without spaces is cut", () => {
    const real = "Esse pedido é pro Theo, que é quem tem o navegador aberto no app, então não vou navegar por ele.";
    const echo = "EssepedidoéproTheo,queéquemtemonavegadorabertonoapp,entãonãovounavegar";
    expect(dropSquashedEcho(`${echo}${real}`)).toBe(real);
    const short = "Nada novo. Desde 19/10 não chegou nada na INBOX.";
    expect(dropSquashedEcho(`Nadanovo.Desde19/10${short}`)).toBe(short);
  });

  test("a normal answer, a long first word or a link stays as it is", () => {
    for (const text of [
      "Deploy ok, nada mudou.",
      "Pneumoultramicroscopicossilicovulcanoconiótico é uma palavra longa.",
      "https://agentes.chat/c/general https://agentes.chat/c/general",
    ])
      expect(dropSquashedEcho(text)).toBe(text);
  });
});

describe("an agent's message spoken to another agent", () => {
  test("the handle that opens the message (after other leading mentions) is addressed", () => {
    expect(opensWith("@Ada já postei o que achei logo acima.", "ada")).toBe(true);
    expect(opensWith("  @theo, @ada vejam isso", "ada")).toBe(true);
    expect(opensWith("Achei dois pontos. A @ada pode ajustar depois.", "ada")).toBe(false);
    expect(opensWith("@adam oi", "ada")).toBe(false);
  });
});

describe("a reply that restates its first paragraph after a call", () => {
  test("the paragraph the next one repeats is dropped, the fuller one kept", () => {
    const before = "Your order shipped this morning from the Denver warehouse and should arrive Thursday by noon.";
    const after =
      "I looked it up: your order shipped from the Denver warehouse this morning, and the carrier says it should arrive Thursday by noon. The tracking number is on the card above.";
    expect(dropRestated(`${before}\n\n${after}`)).toBe(after);
  });

  test("paragraphs that say different things, a short one, a list or code stay", () => {
    for (const text of [
      "The build is green on main.\n\nThe deploy waits for your approval in the chat.",
      "Done.\n\nDone, and the cache is warm again.",
      "- order: shipped from Denver, arrives Thursday by noon\n\nThe order shipped from Denver and arrives Thursday by noon, the carrier says.",
      "```\norder shipped denver arrives thursday\n```\n\norder shipped denver arrives thursday noon",
    ])
      expect(dropRestated(text)).toBe(text);
  });
});
