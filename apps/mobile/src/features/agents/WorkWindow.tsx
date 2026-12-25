import { useDesktopPicture } from "@agenteschat/client";
import type { AgentColorName } from "@agenteschat/ui/agent/engine";
import { gradientOf } from "@agenteschat/ui/agent/engine";
import { agentTones, softTones } from "@agenteschat/ui/sky/math";
import { Image } from "expo-image";
import { type ReactNode, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { Dither } from "@/sky/Dither";
import { fonts, Icon, PixelOrbit, TakesOver, Text, useChanges, useTheme, weights } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { TextCap } from "@/ui/text-scale";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { useCallLogo } from "../chat/ToolCalls";
import { useOrgId } from "../shared/hooks";
import { SiteIcon } from "../shared/SiteIcon";
import type { WindowShown } from "./at-work";
import { useBeat } from "./WorkSteps";

/** How tall the window is, whatever it shows: what an agent opens never moves its card. */
export const WINDOW = 86;
const CORNER = 12;
/** The browser's bar over its page. */
const BAR = 24;
const DOTS = ["close", "fold", "grow"];

/** A terminal is dark whatever the theme, as the agent's own is. */
const TERMINAL = { ground: "#101014", ink: "#e6e6ea" };

export interface WorkWindowProps {
  agentId: string;
  color: AgentColorName;
  shown: WindowShown;
  /** What its open tool does now ("Reading GitHub"). */
  doing: string;
  /** At work: what beats beats, and an empty desk says it thinks. */
  on: boolean;
  /** When this work began: a picture from before it is of something else. */
  since: string | null;
  /** Its picture may be asked for: the strip is in sight and has few of them. */
  pictured: boolean;
}

/**
 * What an agent at work has open, as a little window: the last picture of its screen when the person may watch it, else
 * a drawing of what the server says of it, the page by its address, the terminal by its command, an app or a tool of
 * ours on its desk. Decorative: its card says the same in words.
 */
export function WorkWindow({ agentId, color, shown, doing, on, since, pictured }: WorkWindowProps) {
  const { colors: c } = useTheme();
  const onScreen = shown.kind === "page" || shown.kind === "screen";
  const picture = usePicture(agentId, onScreen ? since : null, onScreen && pictured);
  const [what, key] = picture
    ? [<Picture key="picture" source={picture} />, "picture"]
    : drawing({ shown, doing, on, color });
  const changes = useChanges(key);
  return (
    <TextCap max={CHROME_MAX_SCALE}>
      <View
        style={[styles.window, { borderColor: c.line2, backgroundColor: c.bg }]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {changes === 0 ? what : <TakesOver key={changes}>{what}</TakesOver>}
      </View>
    </TextCap>
  );
}

/** The drawing of what it has open, and what makes it another one. */
function drawing({
  shown,
  doing,
  on,
  color,
}: Pick<WorkWindowProps, "shown" | "doing" | "on" | "color">): [ReactNode, string] {
  switch (shown.kind) {
    case "page":
      return [<Page key="page" address={shown.address} />, `page ${shown.address}`];
    case "terminal":
      return [
        <Terminal key="terminal" says={shown.command ?? doing} color={color} on={on} />,
        `terminal ${shown.command ?? doing}`,
      ];
    case "screen":
      return [<Desk key="desk" shown={null} doing={doing} on={on} color={color} />, "screen"];
    default:
      return [
        <Desk key="desk" shown={shown} doing={doing} on={on} color={color} />,
        `desk ${shown.activity ? doing : on} ${shown.detail}`,
      ];
  }
}

/** The last picture of its screen taken since then, as an image's source; null without one, or for who may not watch. */
function usePicture(agentId: string, since: string | null, asks: boolean) {
  const shot = useDesktopPicture(useOrgId(), agentId, { enabled: asks });
  const data = shot && since && Date.parse(shot.capturedAt) >= Date.parse(since) ? shot.data : null;
  // One source per picture, never cached: each is shown once and replaced by the next.
  return useMemo(() => (data ? { uri: `data:image/jpeg;base64,${data}` } : null), [data]);
}

function Picture({ source }: { source: { uri: string } }) {
  return (
    <Image
      source={source}
      cachePolicy="none"
      contentFit="cover"
      contentPosition="top"
      style={styles.whole}
      accessible={false}
    />
  );
}

/** A page in its browser: where it is, and whose site it is. */
function Page({ address }: { address: string | null }) {
  const { colors: c } = useTheme();
  const globe = <Icon name="globe" size={SPACE[6]} color={c.label3} />;
  return (
    <View style={styles.whole}>
      <View style={[styles.bar, { backgroundColor: c.sunken }]}>
        <View style={styles.dots}>
          {DOTS.map((dot) => (
            <View key={dot} style={[styles.dot, { backgroundColor: c.label3 }]} />
          ))}
        </View>
        <Text variant="caption" tone="muted" numberOfLines={1} ellipsizeMode="middle" style={styles.shrink}>
          {address ?? ""}
        </Text>
      </View>
      <View style={[styles.rest, styles.centred]}>
        {address ? <SiteIcon host={address.split("/")[0] ?? address} size={28} fallback={globe} /> : globe}
      </View>
    </View>
  );
}

/** Its terminal: what it runs, and the place where the answer will come. */
function Terminal({ says, color, on }: { says: string; color: AgentColorName; on: boolean }) {
  const [light] = gradientOf(color);
  const beat = useBeat(on);
  return (
    <View style={[styles.whole, styles.terminal, { backgroundColor: TERMINAL.ground }]}>
      <Text variant="caption" numberOfLines={2} style={[styles.mono, { color: TERMINAL.ink }]}>
        <Text variant="caption" style={[styles.mono, { color: light }]}>
          {"› "}
        </Text>
        {says}
      </Text>
      <Animated.View style={[styles.caret, { backgroundColor: light }, beat]} />
    </View>
  );
}

/** Its desk under its own sky: the app or the tool in its hands, or nothing yet while it thinks. */
function Desk({
  shown,
  doing,
  on,
  color,
}: {
  /** Null: its computer's screen, with no picture of it. */
  shown: Extract<WindowShown, { kind: "desk" }> | null;
  doing: string;
  on: boolean;
  color: AgentColorName;
}) {
  const { colors: c, shadows, scheme } = useTheme();
  const logoOf = useCallLogo();
  const tones = scheme === "dark" ? softTones(color, c.raised) : agentTones(color);
  const activity = shown?.activity ?? null;
  // Nothing in its hands and no longer at work: only its sky.
  const empty = shown !== null && activity === null && !on;
  return (
    <View style={[styles.whole, styles.centred]}>
      <Dither kind="computer" tones={tones} pixel={4} animated={false} style={StyleSheet.absoluteFill} />
      {empty ? null : (
        <View style={[styles.tool, { backgroundColor: c.lift, boxShadow: shadows.e1 }]}>
          {activity ? (
            logoOf(activity, 20)
          ) : shown ? (
            <PixelOrbit color={color} still={!on} />
          ) : (
            <Icon name="laptop" size={20} color={c.ink2} />
          )}
          <View style={styles.shrink}>
            <Text variant="footnote" tone="ink" numberOfLines={1} style={styles.doing}>
              {doing}
            </Text>
            {shown?.detail ? (
              <Text variant="caption" tone="muted" numberOfLines={1}>
                {shown.detail}
              </Text>
            ) : null}
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  window: {
    height: WINDOW,
    borderRadius: CORNER,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  // What it shows fills it: a child of its own height, as what comes in stands in a view of its own.
  whole: { width: "100%", height: WINDOW },
  bar: { height: BAR, flexDirection: "row", alignItems: "center", gap: SPACE[2], paddingHorizontal: SPACE[2] },
  dots: { flexDirection: "row", gap: SPACE[1] },
  dot: { width: 4, height: 4, borderRadius: 2 },
  rest: { flex: 1 },
  centred: { alignItems: "center", justifyContent: "center" },
  terminal: { padding: SPACE[3], gap: SPACE[1] },
  mono: { fontFamily: fonts.mono },
  caret: { width: 7, height: 14 },
  tool: {
    maxWidth: "88%",
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[2],
    paddingVertical: SPACE[2],
    paddingHorizontal: SPACE[3],
    borderRadius: CORNER,
    borderCurve: "continuous",
  },
  doing: { fontWeight: weights.semibold },
  shrink: { flexShrink: 1 },
});
