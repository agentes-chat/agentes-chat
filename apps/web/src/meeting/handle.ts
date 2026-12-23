import type { MeetingHandle } from "@agenteschat/client";

declare global {
  interface Window {
    __agentesMeeting?: MeetingHandle;
  }
}

/** The meeting guest's own handle on this page, if the page is one of the two it films. */
export const meetingHandle = () => (typeof window === "undefined" ? undefined : window.__agentesMeeting);

/**
 * A page an outside meeting's guest opens (`/meeting/<meetingId>?view=camera` or `?view=stage`), with its token put on
 * the window before the app loaded. Its own module, so the app's entry checks it without loading either view.
 */
export const onMeetingView = () =>
  window.location.pathname.startsWith("/meeting/") && typeof meetingHandle()?.token === "string";
