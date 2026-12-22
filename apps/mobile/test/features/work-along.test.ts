import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { markedPieces, markInk } from "@agenteschat/client/lib/activity";
import type { WorkItem } from "@agenteschat/client/lib/working";
import {
  ALONG_STRIP,
  alongHref,
  alongInAccessory,
  alongRunId,
  alongStrip,
  alongStripBottom,
  alongWords,
  givesWay,
  runMenuItems,
  workAlong,
} from "../../src/features/work-along/logic";
import { translator } from "./fixtures";

const NOW = Date.parse("2026-11-14T12:00:00.000Z");
const item = (over: Partial<WorkItem> = {}): WorkItem => ({
  key: "r:r-1",
  agentId: "atlas",
  kind: "run",
  what: null,
  channelId: "c-vendas",
  threadId: null,
  where: { kind: "channel", name: "vendas" },
  missionId: null,
  plan: null,
  since: new Date(NOW - 5 * 60_000).toISOString(),
  waiting: false,
  forAgentId: null,
  messageId: null,
  ...over,
});

describe("the work-along line, the phone's Agora (ADR 0128 addendum)", () => {
  test("its words: whom it helps, what waits on you, what it is on", async () => {
    const t = await translator("pt-BR");
    expect(alongWords(t, item({ forAgentId: "ada" }), "Atlas", "Ada")).toBe("Atlas · ajudando a Ada");
    expect(alongWords(t, item({ waiting: true, forAgentId: "ada" }), "Atlas", "Ada")).toBe("Atlas · esperando você");
    expect(alongWords(t, item({ what: "Corrigir o link" }), "Atlas")).toBe("Atlas · Corrigir o link");
    expect(alongWords(t, item(), "Atlas")).toBe("Atlas está trabalhando");
    const en = await translator("en");
    expect(alongWords(en, item({ forAgentId: "ada" }), "Atlas", "Ada")).toBe("Atlas · helping Ada");
    // On a short line the names and a title give way, the words between them stay whole.
    const long = "Bartolomeu Constantino de Albuquerque e Vasconcelos";
    expect(markedPieces(alongWords(t, item({ forAgentId: "ada" }), long, "Ada", markInk))).toEqual([
      { text: long, bold: true },
      { text: " · ajudando a ", bold: false },
      { text: "Ada", bold: true },
    ]);
    // A short name stays whole beside a long one: "Ada · ajudando o Bartolomeu…".
    expect(markedPieces(alongWords(t, item({ forAgentId: "atlas" }), "Ada", long, markInk)).map(givesWay)).toEqual([
      false,
      false,
      true,
    ]);
    expect(markedPieces(alongWords(t, item({ what: "Corrigir o link" }), "Atlas", undefined, markInk))).toEqual([
      { text: "Atlas", bold: true },
      { text: " · ", bold: false },
      { text: "Corrigir o link", bold: true },
    ]);
  });

  test("a tap: one piece of work opens its place, at the reply that handed it; several open the task manager", () => {
    const handed = item({ threadId: "t-9", messageId: "m-9", forAgentId: "ada" });
    expect(alongHref(handed, 0)).toBe("/chat/c-vendas?thread=t-9&m=m-9");
    expect(alongHref(handed, 2)).toBe("/task-manager");
    // Its long press acts on a run; a mission has none.
    expect(alongRunId(handed)).toBe("r-1");
    expect(alongRunId(item({ key: "m:mission-1", kind: "mission" }))).toBeNull();
  });

  test("a long press: Ver passos for a run the task manager lists, Parar for who may; a run it hides opens its place", () => {
    expect(runMenuItems({ canStop: true })).toEqual(["steps", "stop"]);
    expect(runMenuItems({ canStop: false })).toEqual(["steps"]);
    // Two agents' work, for someone who reads only where it was handed off: no steps to show, never an empty sheet.
    expect(runMenuItems(undefined)).toEqual([]);
    const line = readFileSync(join(import.meta.dir, "../../src/features/work-along/WorkAlong.tsx"), "utf8");
    expect(line.replace(/\s+/g, " ")).toContain(
      "if (items.length === 0 || !task) { router.push(alongHref(lead, 0)); return; }",
    );
  });

  test("what waits on you leads, then the newest long work; a quick reply never shows", () => {
    const quick = item({ key: "r:quick", since: new Date(NOW - 10_000).toISOString() });
    expect(workAlong([quick], NOW)).toBeNull();
    const along = workAlong([item(), item({ key: "r:wait", agentId: "theo", waiting: true }), quick], NOW);
    expect(along?.lead.key).toBe("r:wait");
    expect(along?.others).toBe(1);
  });

  test("in a wide window iOS 26 holds it in the tab bar's accessory; Android and older iOS in a strip on the bar's top", () => {
    expect(alongInAccessory("ios", "26.1")).toBe(true);
    expect(alongInAccessory("ios", "18.4")).toBe(false);
    expect(alongInAccessory("android", 35)).toBe(false);
    // 48 points on iOS; on Android Material's one-line list item, 56dp.
    expect(ALONG_STRIP).toBe(48);
    expect(alongStrip("ios")).toBe(48);
    expect(alongStrip("android")).toBe(56);
    expect(alongStripBottom("android", 24)).toBe(0);
    expect(alongStripBottom("ios", 34)).toBe(83);
  });

  test("the line reads its own words and clock: what stands around the tabs knows only whether there is one", () => {
    const line = readFileSync(join(import.meta.dir, "../../src/features/work-along/WorkAlong.tsx"), "utf8");
    expect(line).toContain(
      "useSyncExternalStore(alongClock.subscribe, () => workAlong(pool, alongClock.now()) !== null)",
    );
    expect(line).not.toContain("useNow(");
  });

  test("its face and its aura move only while the screen it is on shows", () => {
    const line = readFileSync(join(import.meta.dir, "../../src/features/work-along/WorkAlong.tsx"), "utf8");
    expect(line).toContain("const focused = useIsFocused();");
    expect(line).toContain("<LivePause paused={!focused}>");
  });

  test("on Android the strip is one block with Material's navigation bar: its tone, no divider, 56dp, its motion", () => {
    const line = readFileSync(join(import.meta.dir, "../../src/features/work-along/WorkAlong.tsx"), "utf8");
    expect(line).toContain("export const STRIP_HEIGHT = alongStrip(Platform.OS);");
    expect(line).toContain("? { backgroundColor: colors.chrome }");
    expect(line).toContain(": { backgroundColor: colors.raised, borderTopColor: colors.line },");
    expect(line).toContain('? { height: STRIP_HEIGHT, flexDirection: "row" }');
    expect(line).toContain(
      ': { height: STRIP_HEIGHT, borderTopWidth: StyleSheet.hairlineWidth, flexDirection: "row" },',
    );
    // In on the emphasized decelerate curve (300ms), out on the emphasized accelerate one (200ms); iOS keeps its slide.
    expect(line).toContain("const STRIP_IN = SlideInDown.duration(300).easing(Easing.bezier(0.05, 0.7, 0.1, 1));");
    expect(line).toContain("const STRIP_OUT = SlideOutDown.duration(200).easing(Easing.bezier(0.3, 0, 0.8, 0.15));");
    expect(line).toContain("entering={reduced ? undefined : ANDROID ? STRIP_IN : SlideInDown.duration(200)}");
    expect(line).toContain("exiting={reduced ? undefined : ANDROID ? STRIP_OUT : SlideOutDown.duration(200)}");
    // A list item: 16 from the face to the words, the system's ripple in place of the fade, a long press felt as
    // Android's own.
    expect(line).toContain("gap: ANDROID ? 16 : 8");
    expect(line).toContain("android_ripple={rippleOf(colors.ripple)}");
    expect(line).toContain("pressed && !ANDROID && styles.pressed");
    expect(line).toMatch(/if \(ANDROID\) haptics\.medium\(\);\s*else haptics\.selection\(\);/);
  });

  test("'esperando você' is a weight heavier in the ink, Medium on Android: no amber over Conversas", () => {
    const line = readFileSync(join(import.meta.dir, "../../src/features/work-along/WorkAlong.tsx"), "utf8");
    expect(line).toContain("waits: { fontWeight: ANDROID ? weights.medium : weights.semibold },");
    expect(line).not.toContain("colors.amber");
  });
});
