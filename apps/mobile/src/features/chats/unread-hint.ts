import type { Span } from "@agenteschat/client/lib/unread";
import type { ListSight } from "@/ui";

/** The edges of a list an unread row is past, wholly out of sight: none, one, or both at once. */
export const PAST = { none: 0, above: 1, below: 2 } as const;

/** What of the list is in sight now, in the points its rows are placed in; the bar at the foot gives back `lift`. */
export function sightNow(y: number, screen: number, edges: Pick<ListSight, "top" | "bottom">, lift: number): Span {
  "worklet";
  return { top: y, bottom: y + screen - edges.top - edges.bottom - lift };
}

/**
 * Which edges have an unread row past them (`PAST`), as `unreadOutOfView` finds the closest one each way: read on the UI
 * thread at every frame of a scroll, so it only counts.
 */
export function pastEdges(rows: readonly Span[], sight: Span): number {
  "worklet";
  let past: number = PAST.none;
  for (const row of rows) {
    if (row.bottom <= sight.top) past |= PAST.above;
    else if (row.top >= sight.bottom) past |= PAST.below;
  }
  return past;
}
