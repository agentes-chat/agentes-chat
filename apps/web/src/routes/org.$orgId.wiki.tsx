import { createFileRoute } from "@tanstack/react-router";
import { WikiPage } from "@/pages/WikiPage";

const VIEWS = ["graph", "trash"] as const;

/** The wiki's home; `?new=Título` opens "Nova página" (a missing `[[link]]`), `?view=` the graph or the trash. */
export const Route = createFileRoute("/org/$orgId/wiki")({
  validateSearch: (search: Record<string, unknown>): { new?: string; view?: (typeof VIEWS)[number] } => {
    const view = VIEWS.find((v) => v === search.view);
    return { ...(typeof search.new === "string" ? { new: search.new } : {}), ...(view ? { view } : {}) };
  },
  component: function Page() {
    const { new: newTitle, view } = Route.useSearch();
    return (
      <main className="shell__main shell__main--wiki">
        <WikiPage newTitle={newTitle} view={view} />
      </main>
    );
  },
});
