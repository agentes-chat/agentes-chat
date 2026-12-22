import type { RefObject } from "react";
import { type NativeView, useFlight, useHeld, useHoldHost } from "./store";

/** The lifted message's views, read the first time they are asked for. */
const views = () => require("./HoldView") as typeof import("./HoldView");

/** A finger rests on a message: its menu's views are read while it presses in, not once it lifts. */
export const warmHold = () => {
  setTimeout(views, 0);
};

/**
 * Where a held message is lifted (ADR 0310), over every screen like the lightbox. Nothing is drawn while no message
 * is held, and its views load for the first hold: the app's start doesn't evaluate them. `behind` is the app's own
 * view under it: Android blurs a picture of it (iOS blurs the screen live). A reaction picked there is still on its way
 * to its pill once the menu is gone (`ReactionFlight`).
 */
export function HoldMenu({ behind }: { behind?: RefObject<NativeView | null> }) {
  const host = useHoldHost();
  const held = useHeld();
  const flight = useFlight();
  const mine = held && held.host === host ? held : null;
  const flying = flight && flight.host === host ? flight : null;
  if (!mine && !flying) return null;
  const { HoldView, ReactionFlight } = views();
  return (
    <>
      {mine ? <HoldView key={mine.id} held={mine} behind={behind ?? null} /> : null}
      {flying ? <ReactionFlight key={flying.id} flight={flying} /> : null}
    </>
  );
}
