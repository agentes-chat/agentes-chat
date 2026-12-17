import type { AgentColorName, Expression } from "@agenteschat/ui/agent/engine";
import {
  drawOfficeLive,
  type Office,
  type OfficeView,
  officeMoment,
  officeScene,
  presence,
  wakeOnOffice,
} from "@agenteschat/ui/camera/office";
import { H, type Scene, sceneDrawing, W } from "@agenteschat/ui/camera/scenes";
import { Canvas, createPicture, Picture, type SkPicture } from "@shopify/react-native-skia";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { Gaze } from "@/agent/AgentAvatar";
import { type CompiledOp, compile, RecordingContext } from "@/agent/recorder";
import { replay } from "@/agent/skia-ctx";
import { useReducedMotion } from "@/ui";
import { AgentFace } from "../shared/Face";
import { HandFace } from "./hand";

/**
 * An agent's camera on the phone: its room as two still pictures (what is behind it, and the desk in front) with its
 * live face between them, so it nods, looks and reacts as on every tile. The web draws the room alive on a canvas; here
 * the room holds still and only the face moves, which keeps a call light on a phone.
 */

/** Grid rows of the agent's body (46 of the room's 90), as the web's camera. */
const BODY = 46;

type Layers = { back: CompiledOp[]; front: CompiledOp[] };
const recorded = new Map<string, Layers>();

/** A room's still layers as drawing commands; `between` draws on the far layer before the middle one. */
function record(scene: Scene, between?: (g: CanvasRenderingContext2D) => void): Layers {
  const back = new RecordingContext();
  const g = back as unknown as CanvasRenderingContext2D;
  scene.far(g);
  between?.(g);
  scene.mid(g);
  const front = new RecordingContext();
  scene.front(front as unknown as CanvasRenderingContext2D);
  return { back: compile(back.commands), front: compile(front.commands) };
}

/** A room's still layers, recorded once per room. */
function layersOf(id: string): Layers {
  let l = recorded.get(id);
  if (!l) {
    l = record(sceneDrawing(id));
    recorded.set(id, l);
  }
  return l;
}

/** Desk `who`'s camera of office `o` with everyone seated, recorded once per office and desk: no walk, no motion. */
function seatedLayers(scene: Scene, o: Office, who: string): Layers {
  const id = `${scene.id}|${who}|${o.desks.map((d) => `${d.who}:${d.color}`).join(",")}`;
  let l = recorded.get(id);
  if (!l) {
    l = record(scene, (g) => drawOfficeLive(g, o, who, null, 0, 0, new Set()));
    recorded.set(id, l);
  }
  return l;
}

/** How often a shared office is drawn again while someone walks across it: a light 8 frames a second. */
const WALK_FRAME_MS = 125;

/** The room scaled to cover `width` × `height` (cut at the sides or the top and bottom, never letterboxed). */
export function cameraFit(width: number, height: number, seat = 80) {
  const k = Math.max(width / W, height / H);
  const ox = (width - W * k) / 2;
  const oy = (height - H * k) / 2;
  return { k, ox, oy, face: { left: ox + (W / 2 - BODY / 2) * k, top: oy + (seat - BODY) * k, size: BODY * k } };
}

function pictureOf(ops: CompiledOp[], width: number, height: number, k: number, ox: number, oy: number): SkPicture {
  return createPicture(
    (canvas) => {
      canvas.translate(ox, oy);
      canvas.scale(k, k);
      replay(canvas, ops);
    },
    { width, height },
  );
}

/** A reaction the face can hold for a moment: the phone's room stays still, so the face carries it. */
const REACTION_FACE: Record<string, Expression> = {
  smile: "happy",
  laugh: "happy",
  chuckle: "happy",
  excited: "happy",
  proud: "happy",
  relieved: "happy",
  hello: "happy",
  goodbye: "happy",
  thumbs: "happy",
  clap: "happy",
  celebrate: "star",
  impressed: "star",
  idea: "star",
  surprised: "surprised",
  mindblown: "surprised",
  confused: "dizzy",
  hurt: "closed",
  sad: "closed",
  sympathetic: "closed",
  sleepy: "closed",
  yawn: "closed",
  embarrassed: "wink",
};
export const reactionFace = (id: string | undefined) => (id ? REACTION_FACE[id] : undefined);

export function AgentCamera({
  agentId,
  scene,
  width,
  height,
  thinking,
  gaze,
  expression,
  handUp = false,
  color,
  office = null,
}: {
  agentId: string;
  scene: string;
  width: number;
  height: number;
  thinking: boolean;
  gaze: Gaze | undefined;
  expression: Expression | undefined;
  /** Its hand is up: the pixel hand beside its head, as on the web's camera. */
  handUp?: boolean;
  /** Its colour, for its hand's tones. */
  color?: AgentColorName;
  /** It sits in a shared office: drawn from its desk there, the others behind it, walks as they happen. */
  office?: OfficeView | null;
}) {
  const still = useReducedMotion();
  const [frame, setFrame] = useState(0);
  const officeScn = office ? officeScene(office.office, office.desk) : null;
  const drawing = officeScn ?? sceneDrawing(scene);
  const fit = cameraFit(width, height, drawing.seat);
  const who = office?.office.desks[office.desk]?.who;
  // The room's pictures, and where the agent is in its office: drawn again on each frame of a walk (`frame`).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `frame` is what draws a walk's next moment
  const drawn = useMemo(() => {
    if (width <= 0 || height <= 0) return null;
    const { k, ox, oy } = cameraFit(width, height);
    const moment = office ? officeMoment(office.office, office.walks, Date.now(), still) : null;
    // The office is recorded again only while a walk is on; seated, it is one picture.
    const l =
      office && who && officeScn && moment
        ? moment.walk
          ? record(officeScn, (g) => drawOfficeLive(g, office.office, who, moment.walk, moment.now, 0, office.speaking))
          : seatedLayers(officeScn, office.office, who)
        : layersOf(drawing.id);
    const there: { rise: number; look?: number } =
      office && who && moment ? presence(office.office, who, moment.walk, moment.now) : { rise: 0 };
    return {
      back: pictureOf(l.back, width, height, k, ox, oy),
      front: pictureOf(l.front, width, height, k, ox, oy),
      there,
      walking: Boolean(moment?.walk) && !still,
    };
  }, [drawing.id, officeScn, width, height, office, who, still, frame]);
  const walking = drawn?.walking ?? false;
  useEffect(() => {
    if (!walking) return;
    const id = setInterval(() => setFrame((n) => n + 1), WALK_FRAME_MS);
    return () => clearInterval(id);
  }, [walking]);
  // A walk whose start is still ahead (this clock behind the worker's), or a stay that ends with no word: draw then.
  useEffect(() => (office ? wakeOnOffice(office, () => setFrame((n) => n + 1)) : undefined), [office]);
  if (!drawn) return null;
  const pictures = drawn;
  const there = drawn.there;
  const gone = there.rise >= 1;
  const look: Gaze | undefined = there.look !== undefined ? "aside" : handUp ? "hand" : gaze;
  return (
    <View style={[StyleSheet.absoluteFill, styles.room]} pointerEvents="none">
      <Canvas style={StyleSheet.absoluteFill}>
        <Picture picture={pictures.back} />
      </Canvas>
      {gone ? null : (
        <View
          style={[
            styles.face,
            { left: fit.face.left, top: fit.face.top - there.rise * ((drawing.seat ?? 80) + 4) * fit.k },
          ]}
        >
          <HandFace up={handUp} color={color} size={Math.round(fit.face.size)}>
            <AgentFace
              agentId={agentId}
              size={Math.round(fit.face.size)}
              framed={false}
              aura={false}
              mode={thinking ? "think" : "idle"}
              gaze={look}
              expression={expression}
            />
          </HandFace>
        </View>
      )}
      <Canvas style={StyleSheet.absoluteFill}>
        <Picture picture={pictures.front} />
      </Canvas>
    </View>
  );
}

const styles = StyleSheet.create({
  room: { overflow: "hidden" },
  face: { position: "absolute" },
});
