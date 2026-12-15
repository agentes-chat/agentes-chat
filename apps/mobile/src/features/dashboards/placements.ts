import type { DashboardSummary, Widget } from "@agenteschat/client";
export function refreshIds(board: {
  id: string;
  canEdit: boolean;
  widgets: Pick<Widget, "id" | "dashboardId" | "status">[];
}) {
  return !board.canEdit
    ? []
    : [
        ...new Set(
          board.widgets
            .filter((w) => w.dashboardId === board.id && w.status !== "updating" && w.status !== "building")
            .map((w) => w.id),
        ),
      ];
}
export function placementChange(
  board: { id: string; kind: string; canEdit: boolean },
  widget: { id: string; dashboardId: string },
  action: "add" | "remove",
) {
  if (!board.canEdit || board.id === widget.dashboardId) return null;
  return {
    dashboardId: board.id,
    home: board.kind === "home",
    widgets: [],
    placement: { action, widgetId: widget.id },
  };
}
export function filteredBoards(boards: DashboardSummary[], q: string, filter: string, stars: string[]) {
  const term = q.trim().toLowerCase();
  return boards.filter(
    (b) =>
      (filter === "mine"
        ? b.mine
        : filter === "shared"
          ? b.audience !== "private"
          : filter === "stars"
            ? stars.includes(b.id)
            : true) && b.title.toLowerCase().includes(term),
  );
}
