import { type LivePresent, type LiveRoom, useLivePeers } from "@agenteschat/client";
import { joinNames } from "@agenteschat/client/lib/format";
import type { Peer } from "@agenteschat/live/awareness";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Count, FacePile, PressScale, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { Face } from "../../shared/Face";
import { hereFaces } from "../logic";
import { hereRoute } from "../routes";
import { usePeerLook } from "./peers";

/** The faces' size in the bar, and the ring around each (the bar's color, or the person's while they edit). */
const FACE = 20;
const RING = 2;

/**
 * Who else is in a live file now, in its bar (ADR 0196 §5): up to three faces overlapping, then "+N", as a
 * conversation's pill shows who is in it. People are circles, agents their tile; whoever edits is ringed in their own
 * color, and an agent at work moves. Hidden people never come (the server leaves them out). A tap opens the list of who
 * is here, to follow one of them. Nothing while the person is alone in the file.
 */
export const HereFaces = memo(function HereFaces({
  room,
  fileId,
  ring,
}: {
  room: LiveRoom | null;
  fileId: string;
  /** The color behind the faces (the bar's): each face is ringed in it, so the overlap reads. */
  ring?: string;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const look = usePeerLook();
  const peers = useLivePeers(room);
  const { shown, more } = hereFaces(peers);
  if (shown.length === 0) return null;
  const others = shown.length + more;
  const editing = peers.filter((p) => !p.self && p.state.mode === "editing").length;
  return (
    <PressScale
      haptic={false}
      onPress={() => router.push(hereRoute(fileId))}
      accessibilityRole="button"
      accessibilityLabel={t("mobile.live.here.faces", { count: others, editing })}
      hitSlop={10}
      contentStyle={styles.rowIn}
    >
      {shown.map((peer, i) => (
        <StackFace
          key={`${peer.user.kind}:${peer.user.id}`}
          peer={peer}
          first={i === 0}
          ring={ring ?? colors.bg}
          look={look}
        />
      ))}
      {more > 0 ? (
        <View style={[styles.more, styles.overlap, { borderColor: ring ?? colors.bg, backgroundColor: colors.plate }]}>
          <Count value={more} size={11} color={colors.muted} />
        </View>
      ) : null}
    </PressScale>
  );
});

function StackFace({
  peer,
  first,
  ring,
  look,
}: {
  peer: Peer;
  first: boolean;
  ring: string;
  look: ReturnType<typeof usePeerLook>;
}) {
  const agent = peer.user.kind === "agent";
  const editing = peer.state.mode === "editing";
  return (
    <View
      style={[
        styles.face,
        !first && styles.overlap,
        agent ? styles.tile : styles.round,
        { borderColor: editing ? look(peer.user).tint : ring },
      ]}
    >
      <Face
        who={{ type: agent ? "agent" : "person", id: peer.user.id }}
        size={FACE}
        live={false}
        mode={agent && editing ? "run" : "idle"}
      />
    </View>
  );
}

/**
 * Whom something in a file is about (a chip, the line of a slide someone is on), beside words that name them: one face
 * over the other, an agent at work in its aura. `ground`: the one solid color behind them, which parts them.
 */
export function PeerFaces({ who, size, ground }: { who: readonly Peer[]; size: number; ground: string }) {
  const { shown, more } = hereFaces(who);
  const works = shown.map((p) => p.user.kind === "agent" && p.state.mode === "editing");
  return (
    <FacePile size={size} ground={ground} more={more} atWork={works}>
      {shown.map(({ user }, i) => (
        <Face
          key={`${user.kind}:${user.id}`}
          who={{ type: user.kind, id: user.id }}
          size={size}
          live={false}
          mode={works[i] ? "run" : "idle"}
        />
      ))}
    </FacePile>
  );
}

/** A card's faces: this many at most, then "+N". */
const CARD_FACES = 3;
const CARD_FACE = 18;

/** Who is in a file now, as a screen reader says it, by name as on the web; nothing when nobody is in. */
export function useInItNow(present: readonly LivePresent[] | undefined): string | undefined {
  const { t } = useTranslation();
  const look = usePeerLook();
  if (!present?.length) return undefined;
  return t("live.shell.presence.inNow", {
    names: joinNames(
      present.map((p) => look(p).name),
      t,
    ),
  });
}

/**
 * Who is in a file now, on its card (the Drive's, a message's): up to three faces of 18 overlapping, then "+N", from
 * the presence the cards ask for (`useLivePresence`); whoever edits ringed in their color. Nothing when nobody is in.
 * Read out as one, by name (`useInItNow`): nothing beside them says who they are.
 */
export const PresentFaces = memo(function PresentFaces({
  present,
  ring,
  said = false,
  worded = false,
}: {
  present: readonly LivePresent[] | undefined;
  /** The color behind the faces. */
  ring: string;
  /** Inside a control, which is read as one by its own name and never what is in it: that name says who is in. */
  said?: boolean;
  /** The words beside them say who edits: the faces alone, from the line's own start, with no ring in their color. */
  worded?: boolean;
}) {
  const inItNow = useInItNow(present);
  const look = usePeerLook();
  const { colors } = useTheme();
  if (!present || present.length === 0) return null;
  const shown = present.slice(0, CARD_FACES);
  const more = present.length - shown.length;
  return (
    <View
      style={[styles.row, worded && styles.worded]}
      accessible={!said}
      aria-hidden={said}
      accessibilityRole="image"
      accessibilityLabel={inItNow}
    >
      {shown.map((p, i) => {
        const agent = p.kind === "agent";
        const editing = p.mode === "editing";
        // The first of them overlaps nobody.
        const apart = worded && i === 0 ? "transparent" : ring;
        return (
          <View
            key={`${p.kind}:${p.id}`}
            style={[
              styles.face,
              i > 0 && styles.overlap,
              agent ? styles.cardTile : styles.cardRound,
              { borderColor: editing && !worded ? look({ kind: p.kind, id: p.id }).tint : apart },
            ]}
          >
            <Face
              who={{ type: agent ? "agent" : "person", id: p.id }}
              size={CARD_FACE}
              live={false}
              mode={agent && editing ? "run" : "idle"}
            />
          </View>
        );
      })}
      {more > 0 ? (
        <View style={styles.cardMore}>
          <Count value={more} size={11} color={colors.muted} />
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  cardRound: { borderRadius: (CARD_FACE + RING * 2) / 2, overflow: "hidden" },
  cardTile: { borderRadius: Math.round((CARD_FACE + RING * 2) * 0.3) },
  cardMore: { marginLeft: 4 },
  // The bar's faces (inside their press: `contentStyle`), and a card's.
  rowIn: { flexDirection: "row", alignItems: "center" },
  row: { flexDirection: "row", alignItems: "center" },
  // Its ring's room goes past the line's start and end, where nothing of it is drawn.
  worded: { marginHorizontal: -RING },
  face: { borderWidth: RING },
  overlap: { marginLeft: -6 },
  round: { borderRadius: (FACE + RING * 2) / 2, overflow: "hidden" },
  // An agent's tile keeps its corner: 30% of the side, as every face tile.
  tile: { borderRadius: Math.round((FACE + RING * 2) * 0.3) },
  more: {
    minWidth: FACE + RING * 2,
    height: FACE + RING * 2,
    paddingHorizontal: 4,
    borderWidth: RING,
    borderRadius: (FACE + RING * 2) / 2,
    alignItems: "center",
    justifyContent: "center",
  },
});
