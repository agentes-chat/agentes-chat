import type { IconName } from "@agenteschat/ui";

/** The call's glyphs, in one place. */
export const CALL_ICONS = {
  call: "phone",
  micOn: "mic",
  micOff: "mute",
  cameraOn: "video",
  cameraOff: "video",
  screen: "present",
  captions: "note",
  leave: "phone",
  voice: "volume",
  expand: "expand",
  invite: "personAdd",
  capped: "mute",
} as const satisfies Record<string, IconName>;
