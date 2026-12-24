import { expect, test } from "bun:test";
import { spokenDigits } from "../src/spoken-digits";

const digits = (line: string) => spokenDigits(line).digits;

test("a code read out in each language, as figures or as words", () => {
  for (const line of [
    "4271",
    "42 71",
    "It's 4-2-7-1.",
    "４２７１",
    "Lodi, four two seven one",
    "Quatro, dois, sete, um.",
    "cuatro dos siete uno",
    "quatre deux sept un",
    "vier zwo sieben eins",
    "quattro due sette uno",
    "vier twee zeven één",
    "cztery dwa siedem jeden",
    "Четыре два семь один",
    "Dört iki yedi bir",
    "empat dua tujuh satu",
    "よん に なな いち",
    "四二七一です",
    "사이칠일",
    "사 이 칠 일",
    "我的代码是四二七幺",
  ])
    expect([line, digits(line)]).toEqual([line, "4271"]);
  expect(digits("Meia zero nove oh")).toBe("6090");
  expect(digits("sıfır üç beş altı")).toBe("0356");
});

test("a word that is also a digit counts only beside another one or alone", () => {
  expect(digits("Um cliente pediu isso")).toBe("");
  expect(digits("One of us should go")).toBe("");
  expect(digits("还有一个问题")).toBe("");
  expect(digits("이 회의는 언제 끝나요")).toBe("");
  expect(digits("Seven.")).toBe("7");
  expect(digits("We sold 15 of them")).toBe("15");
});

test("what else a line has", () => {
  expect(spokenDigits("Lodi, four two seven one").others).toBe(1);
  expect(spokenDigits("Lodi, what happened in 2024?")).toEqual({ digits: "2024", others: 4 });
  expect(spokenDigits("")).toEqual({ digits: "", others: 0 });
});
