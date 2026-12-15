import { customWidgetWords } from "@agenteschat/client";
import {
  type CustomAction,
  type CustomPart,
  type CustomPress,
  type CustomValue,
  type CustomWidgetSpec,
  type CustomWords,
  checksOf,
  clockOf,
  countdownDelay,
  countdownText,
  customActionKind,
  fillText,
  initialsOf,
  namesOf,
  numberOf,
  primaryIndex,
  textOf,
} from "@agenteschat/ui/widgets/custom";
import { Canvas, Rect } from "@shopify/react-native-skia";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { type LayoutChangeEvent, StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { Button, Icon, LineIcon, RowPressable, Text, useReducedMotion, useTheme } from "@/ui";
import { Line } from "../chat/ChartCard";
import { AgentFace } from "../shared/Face";
import { DitherShape } from "./Dither";
import {
  countdownPieces,
  dotsFigure,
  formatWidgetNumber,
  goalShare,
  roundRectPath,
  shownButtons,
  topRoundedPath,
  type WidgetTone,
  widgetTones,
} from "./logic";
import { PixelProgress, useCardLook, voiceStyle } from "./WidgetLook";

/**
 * The custom kind on the phone (ADR 0310 §4, §5), as the web draws it from the same spec: its parts top to bottom,
 * 8 apart, and its buttons at the card's foot (`CustomButtons`, drawn by the card under what its agent says). On a
 * card with a look its large numbers and words speak in its voice, a countdown in dots as a clock under a day, and its
 * progress in ten cells; its charts take the card's tone, as every kind's do.
 */

/** What a custom widget's buttons and ticks do here: the screen's to carry out. Without them, they wait. */
export interface CustomHandlers {
  /** A change (a button's `set`, `add` or `pick`, a checklist's tick): sent as a press. */
  press?: (press: CustomPress) => void;
  /** A button that opens an address, a place in the app or an agent's conversation (an `ask`'s words filled in). */
  go?: (action: CustomAction) => void;
  /** Whether this person can carry it out here: else no button. */
  can?: (action: CustomAction) => boolean;
  /** The agent a button asks or opens: its face before the button's words. */
  agentOf?: (action: CustomAction) => string | null;
  /** A change on its way: the buttons and ticks wait for it. */
  pending?: boolean;
}

/** A number part's size: a look's fills the card's width (shrinking past it), the standard card's is a number's. */
const NUMBER = { look: 64, lookBig: 72, standard: 30, standardBig: 40 } as const;
/** A countdown's largest size on a look: its card's width shrinks it. */
const COUNT_MAX = { card: 64, big: 72 } as const;
/** A bars part's height. */
const BARS_H = 56;
/** A dots part's largest cell, and the room between cells. */
const DOT_MAX = 14;
const DOT_GAP = 4;
/** A clock's colon: lit, then faint, this long each. */
const BLINK_MS = 500;
/** People's initials: their faces' side. */
const FACE = 24;
/** A checklist's box, on its words' first line. */
const BOX = 20;

export function CustomView({
  spec,
  color,
  big = false,
  compact = false,
  handlers,
}: {
  spec: CustomWidgetSpec;
  color: WidgetTone;
  big?: boolean;
  /** The home's strip: its parts only, the card cuts what doesn't fit. */
  compact?: boolean;
  handlers?: CustomHandlers | undefined;
}) {
  const { t, i18n } = useTranslation();
  const words = useMemo(() => customWidgetWords(t), [t]);
  const locale = i18n.language;
  return (
    <View style={[styles.parts, compact ? styles.partsCompact : null]}>
      {spec.parts.map((part, i) =>
        part.type === "tape" ? null : (
          <Part
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts, in order
            key={i}
            part={part}
            data={spec.data}
            color={color}
            big={big}
            locale={locale}
            words={words}
            handlers={handlers}
          />
        ),
      )}
    </View>
  );
}

function Part({
  part,
  data,
  color,
  big,
  locale,
  words,
  handlers,
}: {
  part: CustomPart;
  data: Record<string, CustomValue> | undefined;
  color: WidgetTone;
  big: boolean;
  locale: string;
  words: CustomWords;
  handlers: CustomHandlers | undefined;
}) {
  const format = (n: number) => formatWidgetNumber(n, locale);
  switch (part.type) {
    case "number": {
      const n = numberOf(part, data);
      return n === null ? null : <CustomNumber text={format(n)} prefix={part.prefix} unit={part.unit} big={big} />;
    }
    case "word": {
      const text = textOf(part, data);
      return text ? <Word text={fillText(text, data, format)} big={big} /> : null;
    }
    case "caption":
      return (
        <Text variant="footnote" tone="muted">
          {fillText(part.text, data, format)}
        </Text>
      );
    case "countdown": {
      const to = textOf(part, data);
      return to ? <Countdown to={to} done={part.done} words={words} color={color} big={big} /> : null;
    }
    case "progress": {
      const n = numberOf(part, data) ?? 0;
      const max = part.max && part.max > 0 ? part.max : 100;
      return <Progress pct={Math.max(0, Math.min(100, (n / max) * 100))} color={color} big={big} />;
    }
    case "bars":
      return <CustomBars values={part.values} labels={part.labels} color={color} locale={locale} />;
    case "line":
      return part.values.length > 1 ? <CustomLine values={part.values} color={color} /> : null;
    case "dots":
      return <CustomDots values={part.values} columns={part.columns} color={color} />;
    case "list":
      return <CustomList rows={part.rows} />;
    case "checklist":
      return <Checklist listKey={part.key} data={data} words={words} handlers={handlers} />;
    case "people":
      return <People names={namesOf(part, data)} caption={part.caption ? fillText(part.caption, data, format) : ""} />;
    case "stars":
      return <Stars value={numberOf(part, data) ?? 0} color={color} label={words.stars} locale={locale} />;
    case "tape":
      return null;
  }
}

/**
 * A number part: its prefix and unit small beside it on its baseline. On a look it speaks in the card's voice and fills
 * the card's width before it shrinks (its separators a round dot in dots); on the standard card, a number widget's.
 */
function CustomNumber({
  text,
  prefix,
  unit,
  big,
}: {
  text: string;
  prefix?: string | undefined;
  unit?: string | undefined;
  big: boolean;
}) {
  const { colors: c } = useTheme();
  const look = useCardLook();
  const size = look ? (big ? NUMBER.lookBig : NUMBER.look) : big ? NUMBER.standardBig : NUMBER.standard;
  const voice = look ? voiceStyle(look.voice) : null;
  const affix = [styles.affix, voice, { color: c.muted }, look ? styles.affixLook : null];
  return (
    <View style={styles.figure} accessible accessibilityLabel={[prefix, text, unit].filter(Boolean).join(" ")}>
      {prefix ? <Text style={affix}>{prefix}</Text> : null}
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.35}
        style={[
          styles.num,
          voice,
          { fontSize: size, lineHeight: Math.round(size * (look ? 1 : 1.13)), color: c.ink },
          styles.shrink,
        ]}
      >
        {look?.voice === "dots" ? dotsFigure(text) : text}
      </Text>
      {unit ? <Text style={affix}>{unit}</Text> : null}
    </View>
  );
}

/** A word part: large, wrapping, in the card's voice on a look. */
function Word({ text, big }: { text: string; big: boolean }) {
  const { colors: c } = useTheme();
  const look = useCardLook();
  const size = big ? 32 : 28;
  return (
    <Text
      style={[
        styles.word,
        look ? voiceStyle(look.voice) : null,
        { fontSize: size, lineHeight: Math.round(size * 1.15), color: c.ink },
      ]}
    >
      {text}
    </Text>
  );
}

/**
 * A countdown to a time. A day or more away it says the time left in words ("3 d 4 h"), its numbers large and its
 * units small; under a day it is a clock ("4:12:09", "25:40" under an hour) whose colon blinks, ticking each second.
 * On a look it speaks in dots, as large as its card's width lets it; on the standard card, in the card's tone.
 */
function Countdown({
  to,
  done,
  words,
  color,
  big,
}: {
  to: string;
  done?: string | undefined;
  words: CustomWords;
  color: WidgetTone;
  big: boolean;
}) {
  const { scheme } = useTheme();
  const look = useCardLook();
  const at = Date.parse(to);
  const [now, setNow] = useState(() => Date.now());
  const [width, setWidth] = useState(0);
  const left = Number.isNaN(at) ? 0 : at - now;
  useEffect(() => {
    const delay = Number.isNaN(at) ? null : countdownDelay(left);
    if (delay === null) return;
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [at, left]);
  const text = countdownText(left, done, words);
  if (!text) return null;
  const tone = widgetTones(color, scheme === "dark").stroke;
  const clock = clockOf(left);
  const pieces = clock ? null : countdownPieces(text);
  // How wide it reads, in digits: a colon and a unit's letter take less than a digit (the web's measure).
  const chars = clock
    ? clock.join("").length + (clock.length - 1) * 0.3
    : (pieces ?? []).reduce((n, p) => n + (p.digits ? p.text.length : p.text.length * 0.4), 0);
  const most = look ? (big ? COUNT_MAX.big : COUNT_MAX.card) : big ? 32 : 28;
  const size = look && width > 0 ? Math.min(most, Math.floor(width / (Math.max(1, chars) * 0.62))) : most;
  const digits = [
    styles.count,
    look ? styles.countDots : null,
    { fontSize: size, lineHeight: Math.round(size * (look ? 0.92 : 1.15)), color: tone },
  ];
  const onLayout = (e: LayoutChangeEvent) => setWidth(Math.round(e.nativeEvent.layout.width));
  return (
    <View onLayout={onLayout} accessible accessibilityRole="timer" accessibilityLabel={text}>
      {clock ? (
        <View style={styles.clock} importantForAccessibility="no-hide-descendants">
          {clock.map((group, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the clock's groups, in order
            <View key={i} style={styles.clock}>
              {i > 0 ? <Colon size={size} color={tone} /> : null}
              <Text style={digits}>{group}</Text>
            </View>
          ))}
        </View>
      ) : (
        <Text style={digits} importantForAccessibility="no-hide-descendants">
          {(pieces ?? []).map((p, i) =>
            p.digits ? (
              p.text
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: the words' pieces, in order
              <Text key={i} style={[styles.unitSmall, { fontSize: Math.round(size * 0.3) }]}>
                {p.text}
              </Text>
            ),
          )}
        </Text>
      )}
    </View>
  );
}

/** A clock's colon: two round dots in the digits' tone, blinking each second (still with reduced motion). */
function Colon({ size, color }: { size: number; color: string }) {
  const reduced = useReducedMotion();
  const on = useSharedValue(1);
  useEffect(() => {
    if (reduced) {
      on.value = 1;
      return;
    }
    // Half a second lit, half a second faint, as the web's `steps(1)`: no fade between.
    on.value = withRepeat(
      withSequence(
        withDelay(BLINK_MS, withTiming(0.3, { duration: 0 })),
        withDelay(BLINK_MS, withTiming(1, { duration: 0 })),
      ),
      -1,
    );
    return () => cancelAnimation(on);
  }, [reduced, on]);
  const blink = useAnimatedStyle(() => ({ opacity: on.value }));
  const dot = Math.max(3, Math.round(size * 0.09));
  return (
    <Animated.View style={[styles.colon, { width: Math.round(size * 0.28), gap: Math.round(size * 0.2) }, blink]}>
      <View style={{ width: dot, height: dot, borderRadius: dot / 2, backgroundColor: color }} />
      <View style={{ width: dot, height: dot, borderRadius: dot / 2, backgroundColor: color }} />
    </Animated.View>
  );
}

/** Progress: ten cells on a look, else a goal's dithered track. */
function Progress({ pct, color, big }: { pct: number; color: WidgetTone; big: boolean }) {
  const look = useCardLook();
  if (look) return <PixelProgress pct={pct} color={color} />;
  return <Track pct={pct} color={color} big={big} />;
}

/** A goal's track: outlined, filled with the card's dither up to its share. */
function Track({ pct, color, big }: { pct: number; color: WidgetTone; big: boolean }) {
  const { colors: c, scheme } = useTheme();
  const tones = widgetTones(color, scheme === "dark");
  const [width, setWidth] = useState(0);
  const height = big ? 16 : 12;
  const inner = height - 3;
  const radius = Math.min(3, (inner - 1.5) / 2);
  const fill = Math.round(Math.max(0, width - 3) * goalShare(pct));
  return (
    <View
      onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}
      style={[styles.track, { height, borderColor: c.line2 }]}
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: Math.round(pct) }}
    >
      {fill > 3 ? (
        <Canvas style={{ width: fill, height: inner }}>
          <DitherShape
            width={fill}
            height={inner}
            shape={roundRectPath(0.75, 0.75, fill - 1.5, inner - 1.5, radius)}
            fill={tones.fill}
            stroke={tones.stroke}
          />
        </Canvas>
      ) : null}
    </View>
  );
}

/** Bars of their own: dithered in the card's tone with a clean top, the highest one solid, their labels under them. */
function CustomBars({
  values,
  labels,
  color,
  locale,
}: {
  values: number[];
  labels?: string[] | undefined;
  color: WidgetTone;
  locale: string;
}) {
  const { scheme } = useTheme();
  const tones = widgetTones(color, scheme === "dark");
  const [width, setWidth] = useState(0);
  const max = Math.max(0, ...values) || 1;
  const top = values.indexOf(Math.max(...values));
  const n = values.length;
  const slot = n > 0 ? (width - DOT_GAP * (n - 1)) / n : 0;
  const said = values
    .map((v, i) => `${labels?.[i] ? `${labels[i]}: ` : ""}${formatWidgetNumber(v, locale)}`)
    .join(", ");
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={said}>
      <View style={{ height: BARS_H }} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}>
        {slot > 1 ? (
          <Canvas style={StyleSheet.absoluteFill}>
            {values.map((v, i) => {
              const h = Math.max(4, Math.round((Math.max(0, v) / max) * BARS_H));
              const x = Math.round(i * (slot + DOT_GAP));
              const w = Math.round(slot);
              const y = BARS_H - h;
              return i === top ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: the bars, in order
                <Rect key={i} x={x} y={y} width={w} height={h} color={tones.stroke} />
              ) : (
                <DitherShape
                  // biome-ignore lint/suspicious/noArrayIndexKey: the bars, in order
                  key={i}
                  x={x}
                  y={y}
                  width={w}
                  height={h}
                  shape={topRoundedPath(0, 0, w, h, 2)}
                  outline={`M0 1H${w}`}
                  fill={tones.fill}
                  stroke={tones.stroke}
                  strokeWidth={2}
                />
              );
            })}
          </Canvas>
        ) : null}
      </View>
      {labels && labels.length > 0 ? (
        <View style={styles.axis} importantForAccessibility="no-hide-descendants">
          {values.map((_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the labels, in order
            <Text key={i} variant="caption" tone="faint" numberOfLines={1} style={styles.axisLabel}>
              {labels[i] ?? ""}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** A line of its own: the chat's line, bare, in the card's tone. */
function CustomLine({ values, color }: { values: number[]; color: WidgetTone }) {
  const spec = useMemo(
    () => ({
      type: "line" as const,
      title: "",
      labels: values.map((_, i) => String(i)),
      series: [{ name: "", values }],
    }),
    [values],
  );
  return <Line spec={spec} accent={color} big={false} spark height={BARS_H} />;
}

/** A row of results or a grid of hours: each cell solid at 1, empty at 0, dithered between. */
function CustomDots({ values, columns, color }: { values: number[]; columns?: number | undefined; color: WidgetTone }) {
  const { colors: c, scheme } = useTheme();
  const tones = widgetTones(color, scheme === "dark");
  const [width, setWidth] = useState(0);
  const cols = Math.max(1, Math.min(columns ?? values.length, 24));
  const rows = Math.ceil(values.length / cols);
  const cell = Math.max(2, Math.min(DOT_MAX, Math.floor((width - DOT_GAP * (cols - 1)) / cols)));
  const height = rows * cell + Math.max(0, rows - 1) * DOT_GAP;
  return (
    <View
      style={{ height: width > 0 ? height : DOT_MAX }}
      onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}
      importantForAccessibility="no-hide-descendants"
    >
      {width > 0 ? (
        <Canvas style={StyleSheet.absoluteFill}>
          {values.map((v, i) => {
            const level = Math.max(0, Math.min(1, v));
            const x = (i % cols) * (cell + DOT_GAP);
            const y = Math.floor(i / cols) * (cell + DOT_GAP);
            if (level > 0 && level < 1)
              return (
                <DitherShape
                  // biome-ignore lint/suspicious/noArrayIndexKey: the cells, in order
                  key={i}
                  x={x}
                  y={y}
                  width={cell}
                  height={cell}
                  shape={`M0 0H${cell}V${cell}H0Z`}
                  fill={tones.fill}
                  density={level}
                />
              );
            return (
              <Rect
                // biome-ignore lint/suspicious/noArrayIndexKey: the cells, in order
                key={i}
                x={x}
                y={y}
                width={cell}
                height={cell}
                color={level >= 1 ? tones.stroke : c.line2}
              />
            );
          })}
        </Canvas>
      ) : null}
    </View>
  );
}

/**
 * A few rows, as a list widget's on the phone: the words, and a word at the end in the warning or the good color when
 * the agent says so. Its words wrap: a row may say more than a line.
 */
function CustomList({ rows }: { rows: { text: string; meta?: string; tone?: "ok" | "warn" }[] }) {
  const { colors: c } = useTheme();
  return (
    <View>
      {rows.map((row, i) => (
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows, in order
          key={i}
          style={[styles.row, i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.line2 } : null]}
        >
          <Text variant="subhead" style={styles.grow}>
            {row.text}
          </Text>
          {row.meta ? (
            <Text
              variant="footnote"
              style={[
                styles.meta,
                row.tone ? styles.strong : null,
                { color: row.tone === "warn" ? c.warn : row.tone === "ok" ? c.ok : c.faint },
              ]}
            >
              {row.meta}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}

/**
 * A checklist: each item ticks for whoever sees the board (`handlers.press`), the person it is for as their initials
 * beside it. On a lit card an open box is ringed in the ground's muted ink and a ticked one filled with its ink.
 */
function Checklist({
  listKey,
  data,
  words,
  handlers,
}: {
  listKey: string;
  data: Record<string, CustomValue> | undefined;
  words: CustomWords;
  handlers: CustomHandlers | undefined;
}) {
  const { colors: c } = useTheme();
  const items = checksOf(listKey, data);
  if (items.length === 0) return null;
  const done = items.filter((x) => x.done).length;
  const off = !handlers?.press || handlers.pending;
  return (
    <View style={styles.checks} accessibilityLabel={words.checked(done, items.length)}>
      {items.map((item, i) => (
        <RowPressable
          // biome-ignore lint/suspicious/noArrayIndexKey: the items, in order
          key={i}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: item.done, disabled: Boolean(off) }}
          accessibilityLabel={item.who ? `${item.text}, ${item.who}` : item.text}
          disabled={Boolean(off)}
          onPress={() => handlers?.press?.({ check: { key: listKey, index: i } })}
          style={styles.check}
        >
          <LineIcon variant="callout" size={BOX}>
            <View
              style={[styles.box, item.done ? { backgroundColor: c.ink } : { borderWidth: 1.5, borderColor: c.muted }]}
            >
              {item.done ? <Icon name="check" size={13} color={c.bg} /> : null}
            </View>
          </LineIcon>
          <Text variant="callout" tone={item.done ? "muted" : "ink"} style={[styles.grow, item.done && styles.struck]}>
            {item.text}
          </Text>
          {item.who ? <Initials name={item.who} /> : null}
        </RowPressable>
      ))}
    </View>
  );
}

/** A person as their initials in a round plate on the card's own ground. */
function Initials({ name, over = false }: { name: string; over?: boolean }) {
  const { colors: c } = useTheme();
  return (
    <View style={[styles.face, { backgroundColor: c.plate, borderColor: c.raised }, over ? styles.faceOver : null]}>
      <Text variant="caption" style={[styles.initials, { color: c.ink }]}>
        {initialsOf(name)}
      </Text>
    </View>
  );
}

/** People: up to five as their initials, overlapping, then a caption. */
function People({ names, caption }: { names: string[]; caption: string }) {
  if (names.length === 0 && !caption) return null;
  return (
    <View style={styles.people}>
      {names.length > 0 ? (
        <View style={styles.faces} accessible accessibilityLabel={names.join(", ")}>
          {names.slice(0, 5).map((name, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the names, in order
            <Initials key={i} name={name} over={i > 0} />
          ))}
        </View>
      ) : null}
      {caption ? (
        <Text variant="footnote" tone="muted" style={styles.grow}>
          {caption}
        </Text>
      ) : null}
    </View>
  );
}

/** Stars out of five, the reached ones in the card's tone. */
function Stars({
  value,
  color,
  label,
  locale,
}: {
  value: number;
  color: WidgetTone;
  label: (value: string) => string;
  locale: string;
}) {
  const { colors: c, scheme } = useTheme();
  const tone = widgetTones(color, scheme === "dark").stroke;
  const on = Math.max(0, Math.min(5, Math.round(value)));
  return (
    <View
      style={styles.stars}
      accessible
      accessibilityRole="image"
      accessibilityLabel={label(formatWidgetNumber(on, locale))}
    >
      {[0, 1, 2, 3, 4].map((i) => (
        <Icon key={i} name="star" filled={i < on} size={20} color={i < on ? tone : c.lineStrong} />
      ))}
    </View>
  );
}

/**
 * A custom widget's buttons (ADR 0310 §5) under what its agent says, the main one filled: on a lit ground in its
 * `go` tone, at rest on a board plated like the other. One this person can't carry out here isn't drawn; one that
 * asks or opens an agent wears its face before its words. They fill the card's width, as a card's buttons do on a
 * phone: a lone one whole, two side by side on a card the row's width (`wide`), one over the other on a half one.
 */
export function CustomButtons({
  spec,
  handlers,
  wide = false,
}: {
  spec: CustomWidgetSpec;
  handlers?: CustomHandlers | undefined;
  wide?: boolean;
}) {
  const { i18n } = useTranslation();
  const look = useCardLook();
  const format = (n: number) => formatWidgetNumber(n, i18n.language);
  const primary = primaryIndex(spec.buttons ?? []);
  const shown = shownButtons(spec, handlers?.can);
  if (shown.length === 0) return null;
  // At rest on a board a look's card is the standard one: its main button plated like the other (§3).
  const plated = look ? !look.lit : false;
  return (
    <View style={wide ? styles.actsRow : styles.acts}>
      {shown.map(({ button, index }) => {
        const kind = customActionKind(button.action);
        const does = kind === "change" ? handlers?.press : handlers?.go;
        const agentId = kind === "change" ? null : (handlers?.agentOf?.(button.action) ?? null);
        const main = index === primary && !plated;
        const go = main && look?.go ? look.go : null;
        const action =
          "ask" in button.action
            ? { ...button.action, text: fillText(button.action.text, spec.data, format) }
            : button.action;
        return (
          <View key={index} style={wide ? styles.act : null}>
            <Button
              variant={main ? "primary" : "secondary"}
              size="sm"
              label={fillText(button.label, spec.data, format)}
              wide
              disabled={!does || (kind === "change" && Boolean(handlers?.pending))}
              {...(go ? { tint: go.fill, tintInk: go.ink } : {})}
              {...(agentId ? { leading: () => <AgentFace agentId={agentId} size={16} live={false} framed /> } : {})}
              onPress={() => {
                if (kind === "change") handlers?.press?.({ button: index });
                else handlers?.go?.(action);
              }}
            />
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  parts: { gap: 8, minWidth: 0 },
  partsCompact: { gap: 4 },
  figure: { flexDirection: "row", alignItems: "baseline", gap: 4, minWidth: 0 },
  num: { fontWeight: "700", letterSpacing: -0.9, fontVariant: ["tabular-nums"] },
  shrink: { flexShrink: 1, minWidth: 0 },
  affix: { fontSize: 15, fontWeight: "600", letterSpacing: 0 },
  affixLook: { fontSize: 20 },
  word: { fontWeight: "700", letterSpacing: -0.5 },
  count: { fontWeight: "700", fontVariant: ["tabular-nums"] },
  countDots: { fontFamily: voiceStyle("dots").fontFamily, fontWeight: "normal", letterSpacing: 0 },
  unitSmall: { fontWeight: "600", letterSpacing: 0 },
  clock: { flexDirection: "row", alignItems: "center" },
  colon: { alignSelf: "stretch", alignItems: "center", justifyContent: "center" },
  track: { borderRadius: 4, borderWidth: 1.5, overflow: "hidden", justifyContent: "center" },
  axis: { flexDirection: "row", gap: DOT_GAP, paddingTop: 4 },
  axisLabel: { flex: 1, minWidth: 0, textAlign: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8 },
  grow: { flex: 1, minWidth: 0 },
  meta: { flexShrink: 0, maxWidth: "45%", fontVariant: ["tabular-nums"] },
  strong: { fontWeight: "600" },
  checks: { gap: 4 },
  check: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingVertical: 4 },
  box: { width: BOX, height: BOX, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  struck: { textDecorationLine: "line-through" },
  people: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  faces: { flexDirection: "row" },
  face: {
    width: FACE,
    height: FACE,
    borderRadius: FACE / 2,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  faceOver: { marginLeft: -4 },
  initials: { fontWeight: "700", fontSize: 10, lineHeight: 12 },
  stars: { flexDirection: "row", gap: 4 },
  // One over the other, each the card's width; side by side on a card the row's width, each half of it.
  acts: { gap: 8 },
  actsRow: { flexDirection: "row", gap: 8 },
  act: { flex: 1, minWidth: 0 },
});
