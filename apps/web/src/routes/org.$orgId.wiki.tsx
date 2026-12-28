import { createFileRoute, useParams } from "@tanstack/react-router";
import { WikiPage } from "@/pages/WikiPage";

const VIEWS = ["all", "graph", "trash"] as const;

export interface WikiSearch {
  new?: string;
  view?: (typeof VIEWS)[number];
  folder?: string;
}

/**
 * The wiki, its list and every place in it: `?folder=Processos/Vendas` a folder ("" = the pages in none), `?view=` every
 * page, the graph or the trash, `/wiki/<slug>` a page; `?new=Título` opens "Nova página" (a missing `[[link]]`).
 */
export const Route = createFileRoute("/org/$orgId/wiki")({
  validateSearch: (search: Record<string, unknown>): WikiSearch => {
    const view = VIEWS.find((v) => v === search.view);
    // A folder named 2026 typed in the address arrives as a number.
    const folder = typeof search.folder === "number" ? String(search.folder) : search.folder;
    return {
      ...(typeof search.new === "string" ? { new: search.new } : {}),
      ...(view ? { view } : typeof folder === "string" ? { folder } : {}),
    };
  },
  component: function Page() {
    const { new: newTitle, view, folder } = Route.useSearch();
    const { slug } = useParams({ strict: false });
    return (
      <main className="shell__main shell__main--wiki">
        <WikiPage {...(slug ? { slug } : { newTitle, view, folder })} />
      </main>
    );
  },
});
