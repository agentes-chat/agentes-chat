import {
  GROUND_STEP_MS,
  GROUND_STEPS,
  type GroundTones,
  goalCells,
  groundCells,
  type WidgetTexture,
  type WidgetVoice,
} from "@agenteschat/ui/widgets/look";
import {
  Canvas,
  FilterMode,
  Group,
  ImageShader,
  LinearGradient,
  MipmapMode,
  Path,
  Rect,
  RoundedRect,
  type SkImage,
  vec,
} from "@shopify/react-native-skia";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { type LayoutChangeEvent, type StyleProp, StyleSheet, type TextStyle, View, type ViewStyle } from "react-native";
import { fonts, useReducedMotion, useTheme } from "@/ui";
import { ThemeColorsOverride, ThemeSchemeOverride } from "@/ui/theme";
import { cellImage } from "./cell-image";
import { DitherShape } from "./Dither";
import { lookColors, tapeStripes, type WidgetTone, widgetTones } from "./logic";

/**
 * A widget's look on the phone (ADR 0310): its ground, which comes in over the standard card in 2-point cells on the
 * 4 × 4 Bayer order while a calm card is pressed, the ground's colors on what the card draws once lit, the voice of
 * its large numbers and words, its texture, and a custom widget's tape. The web's card draws the same from the same
 * rules (`@agenteschat/ui/widgets/look`).
 */

/** Hard cell edges, as the web's `image-rendering: pixelated`. */
const NEAREST = { filter: FilterMode.Nearest, mipmap: MipmapMode.None };
/** A cell of the ground's order, in points: the web's 2 px. */
const STEP_CELL = 2;
/** The order's tile: four cells each way. */
const STEP_TILE = { x: 0, y: 0, width: 4 * STEP_CELL, height: 4 * STEP_CELL };
/** The texture's checker: 1-point cells, half of them lit, the kit's 2 px dither. */
const CHECKER_TILE = { x: 0, y: 0, width: 2, height: 2 };
/** The tape's height along the card's foot. */
export const TAPE_H = 10;

/** The order's cells lit at each step, as a mask (white where lit), made once a step. */
const stepTiles = new Map<number, SkImage | null>();
function stepTile(step: number): SkImage | null {
  if (!stepTiles.has(step)) {
    const cells = groundCells(step).map((on) => (on ? 1 : 0));
    stepTiles.set(step, cellImage(cells, 4, 4, [null, "#ffffff"]));
  }
  return stepTiles.get(step) ?? null;
}
let checker: SkImage | null | undefined;
const checkerTile = () => {
  if (checker === undefined) checker = cellImage([1, 0, 0, 1], 2, 2, [null, "#ffffff"]);
  return checker;
};

/**
 * Where the dotted texture fades out: from the top corner (whole there) toward the opposite one, gone 62% of the way,
 * as the web's `linear-gradient(to bottom left, …)`, whose line meets the two other corners at its ends.
 */
function textureFade(width: number, height: number) {
  const k = (2 * width * height) / (width * width + height * height);
  return { start: vec(width, 0), end: vec(width - height * k, width * k) };
}

/**
 * The ground under everything a card with a look draws, out to its edges: its color, its texture and its edge (the
 * card's own corners, `round` and the cut `cut`), masked by the order's step. Calm, it rests at no cell; `want` brings
 * it in a step every 30 ms (240 ms in all) and taking it away runs it back from where it got to; with reduced motion it
 * changes at once. `onLit` hears when the ink turns, halfway. Only this layer draws again each step: the card renders
 * again when its ink turns.
 */
export function GroundLayer({
  tones,
  texture,
  want,
  onLit,
  round,
  cut,
  style,
}: {
  tones: GroundTones;
  texture: WidgetTexture;
  want: boolean;
  onLit: (lit: boolean) => void;
  round: number;
  cut: number;
  style: StyleProp<ViewStyle>;
}) {
  const reduced = useReducedMotion();
  const [step, setStep] = useState(want ? GROUND_STEPS : 0);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const target = want ? GROUND_STEPS : 0;
  const lit = step >= GROUND_STEPS / 2;
  useEffect(() => onLit(lit), [lit, onLit]);
  useEffect(() => {
    if (step === target) return;
    if (reduced) {
      setStep(target);
      return;
    }
    const timer = setTimeout(() => setStep((s) => s + (target > s ? 1 : -1)), GROUND_STEP_MS);
    return () => clearTimeout(timer);
  }, [step, target, reduced]);
  const onLayout = (e: LayoutChangeEvent) => {
    const width = Math.round(e.nativeEvent.layout.width);
    const height = Math.round(e.nativeEvent.layout.height);
    setBox((b) => (b.width === width && b.height === height ? b : { width, height }));
  };
  const { width, height } = box;
  const fade = useMemo(() => textureFade(width, height), [width, height]);
  // Its edge, a point wide inside the card's: transparent on a ground dark enough to need none.
  const edge = useMemo(() => {
    const corner = (r: number) => ({ x: r - 0.5, y: r - 0.5 });
    return {
      rect: { x: 0.5, y: 0.5, width: width - 1, height: height - 1 },
      topLeft: corner(round),
      topRight: corner(round),
      bottomRight: corner(round),
      bottomLeft: corner(cut),
    };
  }, [width, height, round, cut]);
  return (
    <View pointerEvents="none" style={style} onLayout={onLayout}>
      {step > 0 && width > 0 && height > 0 ? (
        <Canvas style={StyleSheet.absoluteFill}>
          <Group layer>
            <Rect x={0} y={0} width={width} height={height} color={tones.ground} />
            {texture === "dots" ? (
              <Group layer>
                <Rect x={0} y={0} width={width} height={height} color={tones.line} />
                <Rect x={0} y={0} width={width} height={height} blendMode="dstIn">
                  <ImageShader
                    image={checkerTile()}
                    tx="repeat"
                    ty="repeat"
                    fit="fill"
                    rect={CHECKER_TILE}
                    sampling={NEAREST}
                  />
                </Rect>
                <Rect x={0} y={0} width={width} height={height} blendMode="dstIn">
                  <LinearGradient
                    start={fade.start}
                    end={fade.end}
                    colors={["#000000", "#00000000"]}
                    positions={[0, 0.62]}
                  />
                </Rect>
              </Group>
            ) : null}
            <RoundedRect rect={edge} color={tones.ring} style="stroke" strokeWidth={1} />
            {step < GROUND_STEPS ? (
              <Rect x={0} y={0} width={width} height={height} blendMode="dstIn">
                <ImageShader
                  image={stepTile(step)}
                  tx="repeat"
                  ty="repeat"
                  fit="fill"
                  rect={STEP_TILE}
                  sampling={NEAREST}
                />
              </Rect>
            ) : null}
          </Group>
        </Canvas>
      ) : null}
    </View>
  );
}

/**
 * What a lit card draws, in its ground's colors (ADR 0310 §1): the theme a dark ground needs (a chart's dither, the
 * system's own controls) and its ink, muted words, lines, plates and status pair over the app's. Without `tones` (at
 * rest, or no look) the app's own: the same tree either way, so nothing in the card mounts again when its ink turns.
 */
export function LookTheme({
  tones,
  dark,
  children,
}: {
  tones: GroundTones | null;
  dark: boolean;
  children: ReactNode;
}) {
  const { scheme } = useTheme();
  return (
    <ThemeSchemeOverride scheme={tones ? (dark ? "dark" : "light") : scheme}>
      <GroundColors tones={tones}>{children}</GroundColors>
    </ThemeSchemeOverride>
  );
}

function GroundColors({ tones, children }: { tones: GroundTones | null; children: ReactNode }) {
  const { colors } = useTheme();
  const look = useMemo(() => (tones ? lookColors(colors, tones) : colors), [colors, tones]);
  return <ThemeColorsOverride colors={look}>{children}</ThemeColorsOverride>;
}

/** A card with a look: its voice for its large numbers and words, and whether its ground is lit now. */
export interface CardLook {
  voice: WidgetVoice;
  lit: boolean;
  /** Its main button's fill and words once lit (`go`, `goInk`). */
  go: { fill: string; ink: string } | null;
}

const LookContext = createContext<CardLook | null>(null);
export const CardLookProvider = LookContext.Provider;

/** The look of the card this is drawn in, or null on the standard card. */
export const useCardLook = () => useContext(LookContext);

/**
 * A voice's type on the phone (ADR 0310 §1): the system's own font, the app's display face (Funnel Display, as its
 * large titles), the system's monospace, or Doto's dots. The phone carries one file of each brand face, so the weight
 * is the file's.
 */
export function voiceStyle(voice: WidgetVoice): TextStyle {
  switch (voice) {
    case "display":
      return { fontFamily: fonts.display, fontWeight: "normal", letterSpacing: -1 };
    case "mono":
      return { fontFamily: fonts.mono, fontWeight: "700", letterSpacing: -1.5 };
    case "dots":
      return { fontFamily: fonts.dot, fontWeight: "normal", letterSpacing: 0 };
    default:
      return { fontWeight: "700", letterSpacing: -1.5 };
  }
}

/** A voice's face alone, for its name in the picker: the family, at the words' own size and weight. */
export function voiceFace(voice: WidgetVoice): TextStyle {
  switch (voice) {
    case "display":
      return { fontFamily: fonts.display, fontWeight: "normal" };
    case "mono":
      return { fontFamily: fonts.mono };
    case "dots":
      return { fontFamily: fonts.dot, fontWeight: "normal" };
    default:
      return {};
  }
}

/**
 * A custom widget's warning tape (ADR 0310 §4): ink stripes along the card's foot, out to its edges and clipped by its
 * corners. A calm card at rest hides it.
 */
export function Tape({ style }: { style: StyleProp<ViewStyle> }) {
  const { colors: c } = useTheme();
  const [width, setWidth] = useState(0);
  const d = useMemo(() => tapeStripes(width, TAPE_H), [width]);
  return (
    <View
      pointerEvents="none"
      style={[style, styles.tape]}
      onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}
    >
      {d ? (
        <Canvas style={StyleSheet.absoluteFill}>
          <Path path={d} color={c.ink} opacity={0.9} />
        </Canvas>
      ) : null}
    </View>
  );
}

/** A look's ten cells, 3 apart. */
const CELLS = 10;
const CELL_GAP = 3;

/**
 * Progress on a look (ADR 0310 §1): ten cells 3 apart, the reached ones in the card's tone, the one reached only in
 * part dithered, the rest in the card's line, as its other parts are drawn in pixels.
 */
export function PixelProgress({ pct, color, height = 12 }: { pct: number; color: WidgetTone; height?: number }) {
  const { colors: c, scheme } = useTheme();
  const tones = widgetTones(color, scheme === "dark");
  const [width, setWidth] = useState(0);
  const { cells, part } = goalCells(pct);
  const cell = Math.max(0, (width - CELL_GAP * (CELLS - 1)) / CELLS);
  return (
    <View style={{ height }} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}>
      {cell > 0 ? (
        <Canvas style={StyleSheet.absoluteFill}>
          {Array.from({ length: CELLS }, (_, i) => {
            const x = Math.round(i * (cell + CELL_GAP));
            const w = Math.round(cell);
            // The one reached in part: the card's dither over the line, as the web's tile over its track.
            if (i === cells - 1 && part)
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: the ten cells, in order
                <Group key={i}>
                  <Rect x={x} y={0} width={w} height={height} color={c.line2} />
                  <DitherShape x={x} width={w} height={height} shape={`M0 0H${w}V${height}H0Z`} fill={tones.fill} />
                </Group>
              );
            return (
              <Rect
                // biome-ignore lint/suspicious/noArrayIndexKey: the ten cells, in order
                key={i}
                x={x}
                y={0}
                width={w}
                height={height}
                color={i < cells ? tones.stroke : c.line2}
              />
            );
          })}
        </Canvas>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  tape: { height: TAPE_H },
});
