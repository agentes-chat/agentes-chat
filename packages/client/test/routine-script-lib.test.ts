import { describe, expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next, { type TFunction } from "i18next";
import type { RoutineScript } from "../src/api/types";
import { doneByScript, routineScriptWords, runScriptLine } from "../src/lib/routine-script";

/** ADR 0317: a routine's script in words, on its page and on each run. */

function translator(lng: string): TFunction {
  const i18n = i18next.createInstance();
  void i18n.init({ lng, fallbackLng: "en", resources, initAsync: false, interpolation: { escapeValue: false } });
  return i18n.t.bind(i18n) as TFunction;
}
const en = translator("en");
const pt = translator("pt-BR");

const script = (over: Partial<RoutineScript> = {}): RoutineScript => ({
  id: "rs-1",
  status: "shadow",
  summary: "Says when the Pro plan's price changes.",
  agreements: 1,
  needed: 3,
  finished: 0,
  escalated: 0,
  createdAt: "2026-12-01T12:00:00Z",
  promotedAt: null,
  lastRunAt: null,
  retired: null,
  ...over,
});

describe("a routine's script on its page", () => {
  test("in shadow: how many of its runs matched the agent's so far", () => {
    expect(routineScriptWords(en, script(), "Lia", "en")).toEqual({
      title: "Testing a script",
      line: "Lia wrote it to do this routine without AI: 1 of 3 runs matched so far",
    });
    expect(routineScriptWords(pt, script({ agreements: 2 }), "Lia", "pt-BR").line).toBe(
      "Lia escreveu um script para rodar esta rotina sem IA: 2 de 3 execuções bateram até agora",
    );
  });

  test("active: since when, what it did alone and what it handed to the agent", () => {
    const active = script({ status: "active", promotedAt: "2026-12-03T12:00:00Z", finished: 12, escalated: 1 });
    const words = routineScriptWords(en, active, "Lia", "en");
    expect(words.title).toBe("Runs as a script");
    expect(words.line).toMatch(/^Without AI since .*3.*: did 12 alone and handed 1 to Lia$/);
  });

  test("retired: back with the agent, and why, with a word for a reason it doesn't know", () => {
    const retired = (reason: string) =>
      routineScriptWords(
        en,
        script({ status: "retired", retired: { reason, at: "2026-12-05T12:00:00Z", byUserId: null } }),
        "Lia",
        "en",
      );
    expect(retired("undone")).toEqual({ title: "Back with Lia", line: "Someone sent it back to its agent" });
    expect(retired("disagreed").line).toBe("Its script didn't end a run as Lia did, so it stopped");
    expect(retired("failing").line).toBe("Its script failed, so it stopped");
    expect(retired("from_the_future").line).toBe("Its script stopped");
  });
});

describe("what a run's script did", () => {
  test("none: no line", () => {
    expect(runScriptLine(en, undefined)).toBeNull();
    expect(doneByScript(undefined)).toBe(false);
  });

  test("active: alone without AI, or the agent took it", () => {
    expect(runScriptLine(en, { mode: "active", outcome: "report" })).toBe("Done by its script, without AI");
    expect(runScriptLine(en, { mode: "active", outcome: "silent" })).toBe("Done by its script, without AI");
    expect(doneByScript({ mode: "active", outcome: "silent" })).toBe(true);
    expect(runScriptLine(en, { mode: "active", outcome: "escalate" })).toBe("Its script handed it to the agent");
    expect(runScriptLine(en, { mode: "active", outcome: "error" })).toBe("Its script failed, and the agent did it");
    expect(doneByScript({ mode: "active", outcome: "escalate" })).toBe(false);
  });

  test("tested beside the agent: matched, didn't, failed, or proved nothing", () => {
    expect(runScriptLine(en, { mode: "shadow", outcome: "silent", verdict: "agreed" })).toBe(
      "Its script ran beside the agent and matched",
    );
    expect(runScriptLine(en, { mode: "recheck", outcome: "report", verdict: "disagreed" })).toBe(
      "Its script ran beside the agent and didn't match",
    );
    expect(runScriptLine(en, { mode: "shadow", outcome: "error" })).toBe("Its script failed beside the agent");
    expect(runScriptLine(en, { mode: "shadow", outcome: "escalate" })).toBe("Its script ran beside the agent");
    expect(doneByScript({ mode: "recheck", outcome: "report", verdict: "agreed" })).toBe(false);
  });
});
