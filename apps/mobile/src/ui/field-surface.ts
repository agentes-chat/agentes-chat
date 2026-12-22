import { dark, durations } from "@agenteschat/tokens";
import type { AppColors, Scheme } from "./palette";
import type { OS } from "./type-scale";

/** A border already takes room in some fields. Draw the rim outside the layout everywhere else. */
export function fieldEdges(scheme: Scheme, moreContrast = false) {
  if (scheme === "light") return null;
  const line = moreContrast ? dark.lineStrong : dark.fieldLine;
  const lift = `inset 0px 1px 0px ${dark.fieldHighlight}, 0px 1px 2px ${dark.fieldShade}`;
  return {
    border: { borderColor: line, boxShadow: lift },
    shadow: { boxShadow: `0px 0px 0px 1px ${line}, ${lift}` },
  };
}

export type FieldEdges = ReturnType<typeof fieldEdges>;

/** When Android's search bar grows into the screen header its fill stays, but the edge goes away. */
export function searchBarSurface(colors: AppColors, edges: FieldEdges, mode: "bar" | "raised" | "expanded") {
  return {
    backgroundColor: mode === "raised" ? colors.raised : colors.tonal,
    ...(mode === "expanded" ? null : edges?.shadow),
  };
}

/** Only unselected filters share the search field's rim. */
export function filterSurface(colors: AppColors, edges: FieldEdges, os: OS, selected: boolean) {
  if (os === "android") {
    if (selected) return { backgroundColor: colors.tonal, borderColor: "transparent" };
    if (!edges) return { backgroundColor: "transparent", borderColor: colors.separator };
    return { backgroundColor: colors.raised, ...edges.border };
  }
  if (selected) return { backgroundColor: colors.ink };
  return { backgroundColor: colors.plate, ...edges?.shadow };
}

/** Native glass only when the field floats over the chat and the system allows transparency. */
export function composerGlass(available: boolean, settings: { moreContrast: boolean; reducedTransparency: boolean }) {
  return available && !settings.moreContrast && !settings.reducedTransparency;
}

/** A held recording shares the field's glass. Its wave fades to clear on glass and into the fill otherwise. */
export function voiceSurface(colors: AppColors, glass: boolean) {
  return glass ? null : colors.raised;
}

/** Crossfade the controls with the held recording, on its entrance and exit timings. A solid take covers them. */
export function composerContent(glass: boolean, holding: boolean, reducedMotion: boolean) {
  if (!glass) return null;
  return {
    opacity: holding ? 0 : 1,
    transitionProperty: "opacity" as const,
    transitionDuration: reducedMotion ? 0 : holding ? durations.base : durations.fast,
  };
}

/**
 * A field that only leads somewhere (the right hand's on Conversas): a tap opens a conversation, nothing is typed in
 * it. In dark its fill parts it from the page by itself, and a rim outweighed the words inside. In light, white on
 * white, it has the edge of the cards it stands over. More contrast gives it the message field's rim.
 */
export function doorSurface(colors: AppColors, edges: FieldEdges, shadow: string, moreContrast: boolean) {
  const backgroundColor = colors.raised;
  if (!edges) return { backgroundColor, boxShadow: `0px 0px 0px 0.5px ${colors.line2}, ${shadow}` };
  return moreContrast ? { backgroundColor, ...edges.shadow } : { backgroundColor };
}

/** The capsule and a voice take float over the chat. Light keeps each system's own edge. */
export function composerSurface(colors: AppColors, edges: FieldEdges, os: OS) {
  const backgroundColor = colors.raised;
  if (!edges && os === "android") {
    return { backgroundColor, outlineWidth: 1, outlineColor: colors.separator, outlineStyle: "solid" as const };
  }
  const edge = edges?.shadow.boxShadow ?? `0px 0px 0px 0.5px ${colors.separator}`;
  return { backgroundColor, boxShadow: `${edge}, 0px 8px 22px -12px rgba(0, 0, 0, 0.28)` };
}
