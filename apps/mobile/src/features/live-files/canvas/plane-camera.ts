import { useMemo } from "react";
import { useWindowDimensions } from "react-native";
import {
  type AnimationObject,
  cancelAnimation,
  defineAnimation,
  type SharedValue,
  useAnimatedReaction,
  useDerivedValue,
  useSharedValue,
} from "react-native-reanimated";
import { useReducedMotion } from "@/ui";
import { afterLetGo, thrown } from "@/ui/scroll-physics";
import { os } from "@/ui/Text";
import {
  betweenCams,
  type Cam,
  clearOf,
  type Frame,
  type Pt,
  panBy,
  sameCam,
  toScreen,
  type WBox,
  writesCam,
  zoomAt,
} from "./camera";

/** A value of the UI thread that is only read here. */
type Read<T> = Pick<SharedValue<T>, "get">;

/** What is being written in: its box and the size of its words, in world units. */
export interface Written {
  box: WBox;
  size: number;
}

/** A canvas's camera as the UI thread holds it (ADR 0339): what a finger does to it are the worklets below. */
export interface PlaneCamera {
  /** Its place and its zoom are one value: nothing is ever drawn from half of a move. */
  cam: SharedValue<Cam>;
  /** The zoom alone, for what changes only with it. */
  zoom: Read<number>;
  /** The plane's own box on screen. */
  size: SharedValue<{ width: number; height: number }>;
  /** How much of its top the page's bar covers. */
  over: number;
  /** How much of its foot what floats there covers. */
  under: Read<number>;
  /** Where it is once nothing moves it: where it is going by itself, or where it stands. Null while a finger has it. */
  rest: SharedValue<Cam | null>;
  /** When a finger last moved it. */
  moved: SharedValue<number>;
  /** What one writes in stays in sight, whatever comes over the plane. */
  written: SharedValue<Written | null>;
  /** The person asked their phone for less motion: it goes everywhere at once. */
  still: boolean;
}

export const frameOf = ({ size, over, under }: PlaneCamera): Frame => {
  "worklet";
  const { width, height } = size.get();
  return { width, height, over, under: under.get() };
};

/** What still moves within this far of its rest (points) is as good as still: a touch there is no less a touch. */
const STILL = 12;

/** A finger landed: what moved by itself stands still. Answers whether that is what the touch did. */
export function catches({ cam, rest }: PlaneCamera): boolean {
  "worklet";
  const to = rest.get();
  cancelAnimation(cam);
  rest.set(null);
  if (!to) return false;
  const now = cam.get();
  const left = toScreen(to, now);
  return Math.hypot(left.x, left.y) > STILL || Math.abs(to.s / now.s - 1) > 0.02;
}

/** The finger moved by `dx` and `dy` points, and the plane with it. */
export function drags({ cam, moved }: PlaneCamera, dx: number, dy: number) {
  "worklet";
  moved.set(Date.now());
  cam.set(panBy(cam.get(), dx, dy));
}

/** The zoom changed to `next` about a point of the plane. */
export function zooms({ cam, moved }: PlaneCamera, next: number, focal: Pt) {
  "worklet";
  moved.set(Date.now());
  cam.set(zoomAt(cam.get(), next, focal));
}

/** Whatever moves it stops there. */
export function halts({ cam }: PlaneCamera) {
  "worklet";
  cancelAnimation(cam);
}

/** A finger that lifted leaves the plane where it is, unless something sent it on its way meanwhile. */
export function stays({ cam, rest }: PlaneCamera) {
  "worklet";
  if (!rest.get()) rest.set(cam.get());
}

/**
 * How the plane moves by itself: thrown by a finger at that speed (points a second), evenly at that speed for as long
 * as something keeps it going, or sent somewhere.
 */
type Way = { thrown: Pt } | { steady: Pt } | { to: Cam; lasts: number };

/** Where it is on its way `ms` after it left, and whether it is there. */
function along(from: Cam, way: Way, ms: number): { at: Cam; over: boolean } {
  "worklet";
  if ("thrown" in way) {
    const go = (start: number, velocity: number) => {
      const ends = { low: Number.NEGATIVE_INFINITY, high: Number.POSITIVE_INFINITY };
      return afterLetGo({ from: start * from.s, velocity: -velocity, ...ends }, ms / 1000, os);
    };
    const x = go(from.x, way.thrown.x);
    const y = go(from.y, way.thrown.y);
    return { at: { x: x.at / from.s, y: y.at / from.s, s: from.s }, over: x.over && y.over };
  }
  if ("steady" in way) return { at: panBy(from, (way.steady.x * ms) / 1000, (way.steady.y * ms) / 1000), over: false };
  const left = 1 - Math.min(1, ms / way.lasts);
  // It answers at once and comes to rest softly.
  return left <= 0 ? { at: way.to, over: true } : { at: betweenCams(from, way.to, 1 - left ** 3), over: false };
}

interface Moving extends AnimationObject {
  from: Cam;
  since: number;
}

/** The camera's value on such a way, from wherever it is as it is given to it. */
function withWay(way: Way): Cam {
  "worklet";
  return defineAnimation<Moving>(0 as never, () => {
    "worklet";
    return {
      // Its value is one whole thing: taken as it is, not key by key as the library's own animations take an object.
      isHigherOrder: true,
      since: 0,
      onStart: (moving: Moving, from: Cam, now: number) => {
        moving.from = from;
        moving.since = now;
        moving.current = { ...from };
      },
      onFrame: (moving: Moving, now: number) => {
        // The frame it starts in may be told as a little earlier than the finger that let go.
        if (now < moving.since) moving.since = now;
        const { at, over } = along(moving.from, way, now - moving.since);
        moving.current = { ...at };
        return over;
      },
    } as unknown as Moving;
  }) as unknown as Cam;
}

/** Let go of at that speed (the finger's, points a second): it goes on as the system's own lists do. */
export function letsGo({ cam, rest, moved }: PlaneCamera, vx: number, vy: number) {
  "worklet";
  const since = Date.now() - moved.get();
  const way = { thrown: { x: thrown(vx, since), y: thrown(vy, since) } };
  rest.set(along(cam.get(), way, 60_000).at);
  cam.set(withWay(way));
}

/** This near an edge of what nothing covers, a finger with something in it takes the plane along (points, a second). */
const EDGE = 40;
const EDGE_SPEED = 720;
/** How far towards that edge it goes from where it landed until it means it: what is taken there stays there. */
const MEANS_IT = 24;

/** How much of its speed the plane has on one axis: `near`, how far past the edge's line; `towards`, how far it came. */
const push = (near: number, towards: number) => {
  "worklet";
  const share = (v: number) => Math.min(1, Math.max(0, v));
  return share(near / EDGE) * share(towards / MEANS_IT);
};

/** A finger at `at` (points), which landed at `from`, carries something: near an edge the plane goes on under it. */
export function goesOn(camera: PlaneCamera, at: Pt, from: Pt) {
  "worklet";
  const { cam, moved } = camera;
  const { x, y, w, h } = clearOf(frameOf(camera));
  const across = push(x + EDGE - at.x, from.x - at.x) - push(at.x - (x + w - EDGE), at.x - from.x);
  const down = push(y + EDGE - at.y, from.y - at.y) - push(at.y - (y + h - EDGE), at.y - from.y);
  if (across === 0 && down === 0) {
    halts(camera);
    return;
  }
  moved.set(Date.now());
  cam.set(withWay({ steady: { x: across * EDGE_SPEED, y: down * EDGE_SPEED } }));
}

/** The least and the most a way across the plane lasts (ms). */
const SHORT = 260;
const LONG = 520;

/** Sends the plane to `to`: the farther the way, the longer it takes. */
export function goes(camera: PlaneCamera, to: Cam) {
  "worklet";
  const { cam, rest, still } = camera;
  const from = cam.get();
  rest.set(to);
  if (still || sameCam(from, to)) {
    cancelAnimation(cam);
    cam.set(to);
    return;
  }
  const { w, h } = clearOf(frameOf(camera));
  const far = Math.hypot((to.x - from.x) / w, (to.y - from.y) / h) * Math.min(from.s, to.s);
  cam.set(withWay({ to, lasts: Math.min(LONG, SHORT + 90 * (far + Math.abs(Math.log(to.s / from.s)))) }));
}

/** Its box or what floats over it changed: what is written in stays in sight. */
export function keepsWritten(camera: PlaneCamera) {
  "worklet";
  const written = camera.written.get();
  if (!written) return;
  const to = writesCam(written.box, written.size, camera.rest.get() ?? camera.cam.get(), frameOf(camera));
  if (!sameCam(to, camera.rest.get() ?? camera.cam.get())) goes(camera, to);
}

/** The camera of a canvas's page: `over` its bar's height, `under` what floats at its foot, `at` where it opens. */
export function usePlaneCamera({ over, under, at }: { over: number; under: Read<number>; at: Cam }): PlaneCamera {
  const { width, height } = useWindowDimensions();
  const cam = useSharedValue(at);
  const size = useSharedValue({ width, height });
  const rest = useSharedValue<Cam | null>(at);
  const moved = useSharedValue(0);
  const written = useSharedValue<Written | null>(null);
  const still = useReducedMotion();
  const zoom = useDerivedValue(() => cam.get().s, [cam]);
  const camera = useMemo<PlaneCamera>(
    () => ({ cam, zoom, size, over, under, rest, moved, written, still }),
    [cam, zoom, size, over, under, rest, moved, written, still],
  );
  useAnimatedReaction(
    () => ({ size: size.get(), under: under.get(), written: written.get() }),
    () => keepsWritten(camera),
    [size, under, written, camera],
  );
  return camera;
}
