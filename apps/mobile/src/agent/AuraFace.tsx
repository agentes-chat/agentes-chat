import { WORK_AURA, workAuraColors, workAuraStops } from "@agenteschat/ui/agent/aura";
import type { GroupBlock } from "@agenteschat/ui/agent/group";
import {
  Canvas,
  createPicture,
  type InputRRect,
  Picture,
  type SkCanvas,
  Skia,
  type SkPicture,
  TileMode,
} from "@shopify/react-native-skia";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  type FrameInfo,
  type SharedValue,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
} from "react-native-reanimated";
import { useReducedMotion, useTheme } from "@/ui/theme";
import { auraLayout, blockAura } from "./aura-layout";
import { useLivePaused, workStill } from "./live";

/**
 * The aura's steps a second. Its light moves under a point a step at this rate on a face's size, so the display's own
 * rate (up to 120 a second) drew nearly the same thing again and again, each time on the UI thread.
 */
const AURA_FPS = 30;
const AURA_STEP_MS = 1000 / AURA_FPS;
/** A late frame moves the light on by this much at most: a hitch (or a return from the background) never jumps it. */
const MAX_STEP_MS = 100;

/** What an aura is drawn with, made once on the JS thread. */
interface Aura {
  /** The line's outer edge (the face's tile grown by its width, the corners with it) and its inner one, the tile's. */
  outer: InputRRect;
  inner: InputRRect;
  /** The line's colour (Skia's) and opacity. */
  glow: number[];
  glowAlpha: number;
  /** The running light's sweep, as Skia's colours and positions. */
  colors: number[][];
  positions: number[];
  /** The face's centre, which the light runs round. */
  cx: number;
  cy: number;
  /** Where on the lap this one starts, in seconds: two side by side never run in step. */
  phase: number;
}

/** An aura in its agent's own tones, on a line between two edges, its light round (`cx`, `cy`). */
function auraOf(
  color: string,
  dark: boolean,
  edges: { outer: InputRRect; inner: InputRRect },
  cx: number,
  cy: number,
  phase: number,
): Aura {
  const tones = workAuraColors(color, dark);
  const stops = workAuraStops(tones);
  const rgba = (hex: string, alpha: number) => {
    const c = Skia.Color(hex);
    return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, (c[3] ?? 1) * alpha];
  };
  return {
    ...edges,
    glow: rgba(tones.glow, 1),
    glowAlpha: WORK_AURA.glow,
    colors: stops.map((s) => rgba(s.color, s.alpha)),
    positions: stops.map((s) => s.at),
    cx,
    cy,
    phase,
  };
}

/**
 * The aura at `ms`, drawn into `canvas`: the line, then the running light on it as a sweep turned round the centre (a
 * turn every `lap` seconds from where this face's starts), both crisp and breathing between `WORK_AURA.breathe` once a
 * lap. `still` draws the line alone, stronger and steady.
 */
function drawAura(canvas: SkCanvas, a: Aura, still: boolean, ms: number) {
  "worklet";
  const glow = Skia.Paint();
  glow.setAntiAlias(true);
  glow.setColor(Float32Array.from(a.glow));
  if (still) {
    glow.setAlphaf(WORK_AURA.stillGlow);
    canvas.drawDRRect(a.outer, a.inner, glow);
    return;
  }
  const turn = ((ms / 1000 + a.phase) / WORK_AURA.lap) % 1;
  // Read by index: a worklet's destructuring of a module's constant is not one to trust on the UI thread.
  const low = WORK_AURA.breathe[0];
  const high = WORK_AURA.breathe[1];
  const breath = low + (high - low) * (0.5 - 0.5 * Math.cos(turn * 2 * Math.PI));
  glow.setAlphaf(a.glowAlpha * breath);
  canvas.drawDRRect(a.outer, a.inner, glow);
  const m = Skia.Matrix();
  m.translate(a.cx, a.cy);
  m.rotate(turn * 2 * Math.PI);
  m.translate(-a.cx, -a.cy);
  const light = Skia.Paint();
  light.setAntiAlias(true);
  light.setAlphaf(breath);
  light.setShader(
    Skia.Shader.MakeSweepGradient(
      a.cx,
      a.cy,
      a.colors.map((c) => Float32Array.from(c)),
      a.positions,
      TileMode.Clamp,
      m,
    ),
  );
  canvas.drawDRRect(a.outer, a.inner, light);
}

/**
 * The aura's time in ms on the UI thread, in steps of `AURA_FPS`, that runs only while `moving`: a still aura has no
 * frame callback at all. While an agent at work holds still (`workStill`: a screen sliding in, the app in the
 * background) it stays where it is, read on the UI thread itself, and carries on from there, never jumping. A list
 * moving never holds it: the aura is the sign of work, and it costs the JS thread nothing.
 */
function useAuraClock(moving: boolean): SharedValue<number> {
  const clock = useSharedValue(0);
  const exact = useSharedValue(0);
  const tick = useCallback(
    (frame: FrameInfo) => {
      "worklet";
      if (workStill.value) return;
      exact.value += Math.min(frame.timeSincePreviousFrame ?? 0, MAX_STEP_MS);
      const next = Math.floor(exact.value / AURA_STEP_MS) * AURA_STEP_MS;
      // Written only when it moves: every write draws the aura again.
      if (next > clock.value) clock.value = next;
    },
    [clock, exact],
  );
  const frames = useFrameCallback(tick, false);
  useEffect(() => {
    frames.setActive(moving);
  }, [frames, moving]);
  return clock;
}

/**
 * The picture of `auras` on a canvas of `width` by `height`, recorded on the UI thread at each step of the one clock
 * they share. Still with Reduce Motion, on a screen or a part of one that isn't showing (`LivePause`), and while not
 * `on`; the light carries on where it was.
 */
function useAuraPicture(auras: readonly Aura[], width: number, height: number, on = true): SharedValue<SkPicture> {
  const reduced = useReducedMotion();
  const paused = useLivePaused();
  const clock = useAuraClock(on && !reduced && !paused);
  const bounds = useMemo(() => Skia.XYWHRect(0, 0, width, height), [width, height]);
  // Nothing at all, for a step whose recording failed: nothing on the UI thread may throw.
  const [blank] = useState<SkPicture>(() => createPicture(() => undefined, { width: 1, height: 1 }));
  return useDerivedValue(() => {
    const ms = clock.value;
    try {
      return createPicture((canvas) => {
        for (const aura of auras) drawAura(canvas, aura, reduced, ms);
      }, bounds);
    } catch {
      return blank;
    }
  });
}

/**
 * An agent at work (the web's `AgentAura`, `WORK_AURA`): its face in its aura, a fine line in its own tones right
 * outside the tile's edge, following its corners, that breathes, with a brighter light running round it. With Reduce
 * Motion only the line stays, stronger. Drawn by Skia on the UI thread, under the face, from a clock that runs only
 * while it moves: still on a screen or a part of one that isn't showing (`LivePause`), moving while a list does. Each
 * face starts at its own point of the lap. The aura takes no room: it sits right outside the face. `side`: the side it
 * is drawn for, the face's own unless something around it asks for another. `round`: the face's tile is a circle (its
 * corner half its side, at the end of a pill: the conversation's), and the aura is one too, so it keeps one distance
 * from the pill's curve all along it. `on` false: the face stands in the same frame with no aura drawn and no clock
 * running, so a face whose aura comes and goes (the conversation's pill) keeps its parent and is never made anew; the
 * light carries on where it was.
 */
export function AuraFace({
  color,
  size,
  side = size,
  round = false,
  on = true,
  children,
}: {
  color: string;
  size: number;
  side?: number | undefined;
  round?: boolean | undefined;
  on?: boolean | undefined;
  children: ReactNode;
}) {
  const dark = useTheme().scheme === "dark";
  const [phase] = useState(() => Math.random() * WORK_AURA.lap);
  const { width, box, left, top } = auraLayout(size, side);
  const auras = useMemo(() => {
    // The face's tile grown by `by`, its corners with it (30% of the side, as the face's, or half of it for a round
    // one), in the canvas's middle.
    const tile = (by: number) => {
      const s = side + by * 2;
      const r = (round ? side / 2 : side * 0.3) + by;
      return Skia.RRectXY(Skia.XYWHRect((box - s) / 2, (box - s) / 2, s, s), r, r);
    };
    return [auraOf(color, dark, { outer: tile(width), inner: tile(0) }, box / 2, box / 2, phase)];
  }, [color, dark, side, round, width, box, phase]);
  const picture = useAuraPicture(auras, box, box, on);
  // The aura is drawn first, under the face, and keeps its place among the children whether it is drawn or not, so
  // the face's never changes.
  return (
    <View
      style={{ width: size, height: size }}
      accessibilityElementsHidden={on}
      importantForAccessibility={on ? "no-hide-descendants" : "auto"}
    >
      {on ? (
        <Canvas pointerEvents="none" style={[styles.aura, { width: box, height: box, left, top }]}>
          <Picture picture={picture} />
        </Canvas>
      ) : null}
      {children}
    </View>
  );
}

/** One of a group's agents at work: its colour and its block of the picture. */
export interface WorkingBlock {
  color: string;
  block: GroupBlock;
}

/**
 * A group's agents at work (ADR 0084 §26), each in its own aura right outside its block, in the air between them
 * (`blockAura`): one canvas and one clock for all of them, drawn under the picture of `size`.
 */
export function BlockAuras({ size, air, blocks }: { size: number; air: number; blocks: readonly WorkingBlock[] }) {
  const dark = useTheme().scheme === "dark";
  const [phase] = useState(() => Math.random() * WORK_AURA.lap);
  // Past the picture on every side by the widest line, and a point for its smoothed edge.
  const { auras, past } = useMemo(() => {
    const lines = blocks.map(({ color, block }) => ({ color, block, ...blockAura(block, air) }));
    const past = Math.ceil(Math.max(...lines.map((l) => l.width))) + 1;
    const edge = ({ x, y, width, height, corners: [tl, tr, br, bl] }: (typeof lines)[number]["outer"]): InputRRect => ({
      rect: { x: x + past, y: y + past, width, height },
      topLeft: { x: tl, y: tl },
      topRight: { x: tr, y: tr },
      bottomRight: { x: br, y: br },
      bottomLeft: { x: bl, y: bl },
    });
    return {
      past,
      auras: lines.map(({ color, block, outer, inner }, i) =>
        auraOf(
          color,
          dark,
          { outer: edge(outer), inner: edge(inner) },
          block.left + block.width / 2 + past,
          block.top + block.height / 2 + past,
          phase + i * WORK_AURA.lap * 0.37,
        ),
      ),
    };
  }, [blocks, air, dark, phase]);
  const box = size + past * 2;
  const picture = useAuraPicture(auras, box, box);
  return (
    <Canvas pointerEvents="none" style={[styles.aura, { width: box, height: box, left: -past, top: -past }]}>
      <Picture picture={picture} />
    </Canvas>
  );
}

const styles = StyleSheet.create({
  aura: { position: "absolute" },
});
