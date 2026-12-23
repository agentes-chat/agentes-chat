import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ViewProps } from "react-native";

interface AppPerfNativeModule {
  hasAvatar(key: string): boolean;
  storeAvatar(key: string, bytes: Uint8Array, scale: number): boolean;
  preconnect(url: string): void;
  /** Android alone: it draws the agents itself, from a drawing's numbers (`drawingNumbers`). */
  drawAvatar?(key: string, drawing: Float32Array): boolean;
  drawFace?(id: number, sky: string, drawing: Float32Array): void;
  dropFace?(id: number): void;
  holdAuras?(still: boolean): void;
}

const native = requireOptionalNativeModule<AppPerfNativeModule>("AppPerf");

/** Whether this build includes the native AppPerf module (cached static avatar view & preconnect). */
export const HAS_STATIC_AVATAR = native !== null;

/** Native UIImageView / ImageView backed by an in-memory decoded image cache (zero GPU Canvas per row). */
export const StaticAvatarView = native
  ? requireNativeView<ViewProps & { avatarKey: string }>("AppPerf", "StaticAvatarView")
  : null;

/**
 * Android's own view for a living agent: the still picture `avatarKey` until its first frame and while it isn't
 * `living`, then the latest frame sent to its number (`drawFace`). A Skia canvas there is a surface of its own, and
 * each frame of each one cost the main thread a change of GL context and a buffer swap: a few agents on the screen took
 * nearly all of a slow phone's. This one is drawn with everything else, in the window's one pass.
 */
export const LiveAvatarView = native?.drawFace
  ? requireNativeView<ViewProps & { face: number; avatarKey: string; living: boolean }>("AppPerf", "LiveAvatarView")
  : null;

/**
 * Android's own view for the auras of who is at work, for the same reason: `auras` as `auraNumbers` writes them, `pixels`
 * to a point. Not `moving`, the light rests where it was; `steady` (Reduce Motion), the line alone.
 */
export const AuraView = native?.holdAuras
  ? requireNativeView<ViewProps & { auras: number[][]; pixels: number; moving: boolean; steady: boolean }>(
      "AppPerf",
      "AuraView",
    )
  : null;

/** Whether Android draws a still picture from its numbers by itself (`drawNativeAvatar`). */
export const DRAWS_AVATARS = Boolean(native?.drawAvatar);

/** Draws a still picture into native memory under `key` from its numbers. */
export function drawNativeAvatar(key: string, drawing: Float32Array): boolean {
  return native?.drawAvatar?.(key, drawing) ?? false;
}

/** The next frame of the living face `id`, over the still picture `sky` when it stands in a tile (`""` for none). */
export function drawFace(id: number, sky: string, drawing: Float32Array): void {
  native?.drawFace?.(id, sky, drawing);
}

/** The living face `id` is gone, with the pictures it kept. */
export function dropFace(id: number): void {
  native?.dropFace?.(id);
}

/** Holds every aura where it is while `still` (a screen sliding in, the app away). */
export function holdAuras(still: boolean): void {
  native?.holdAuras?.(still);
}

/** Whether `key` is already decoded and cached in native memory. */
export function hasNativeAvatar(key: string): boolean {
  return native ? native.hasAvatar(key) : false;
}

/** Stores PNG bytes in native memory under `key` at display `scale`, decoded once for zero-cost scroll blits. */
export function storeNativeAvatar(key: string, bytes: Uint8Array, scale: number): boolean {
  return native ? native.storeAvatar(key, bytes, scale) : false;
}

/** Warms DNS + TCP + TLS to `url` on a native background thread (no-op if already warmed). */
export function preconnectServer(url: string): void {
  native?.preconnect(url);
}
