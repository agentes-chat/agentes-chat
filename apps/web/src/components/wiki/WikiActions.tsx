import type { WikiFolderState, WikiPageSummary } from "@agenteschat/client";
import { can } from "@agenteschat/client/lib/permissions";
import type { WikiFolder } from "@agenteschat/client/lib/wiki";
import { folderAt, inFolder, pagesIn } from "@agenteschat/client/lib/wiki-places";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ComponentProps, createContext, type ReactNode, useContext, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { copyText, type MenuEntry } from "@/lib/context-menu";
import { useToast } from "@/lib/toast";
import { type AccessOf, WikiAccessDialog } from "./WikiAccess";
import { WikiBulkDeleteDialog } from "./WikiBulk";
import { type Placing, WikiPlaceDialog } from "./WikiFolders";

/** Where one is in the wiki: a page, a folder ("" = the pages in none), a view, or a page not saved yet. */
export type WikiPlace =
  | { at: "page"; slug: string }
  | { at: "folder"; folder: string }
  | { at: "home" | "all" | "graph" | "trash" | "new" };

/** A place without a page of its own, in the address of `/wiki`. */
const searchOf = (to: WikiPlace) =>
  to.at === "folder"
    ? { folder: to.folder }
    : to.at === "all" || to.at === "graph" || to.at === "trash"
      ? { view: to.at }
      : {};

type Open =
  | { what: "place"; placing: Placing }
  | { what: "access"; of: AccessOf }
  | { what: "delete"; folder: string }
  | { what: "delete-page"; page: WikiPageSummary };

/** One dialog per place: from a page's to its folder's, it starts over. */
const accessKey = (of: AccessOf) => ("page" in of ? of.page.id : "folder" in of ? `/${of.folder}` : "pages");

interface WikiActs {
  /** Whether this person writes the wiki (`edit_wiki`, ADR 0085): makes, moves and deletes pages and folders. */
  writes: boolean;
  /** Whether they also choose who opens a folder (`manage_roles`; the server checks the same). */
  shares: boolean;
  folders: readonly WikiFolderState[];
  root: WikiFolder<WikiPageSummary>;
  /** A new page being written, in `folder`; without one, where the person is. */
  newPage: (folder?: string) => void;
  /** Ends what is being written and closes the list over the page (a narrow window). */
  leave: () => void;
  open: (what: Open) => void;
  /** What can be done with a folder and with a page, for their ⋯ and their right click. */
  folderMenu: (folder: string) => MenuEntry[];
  pageMenu: (page: WikiPageSummary) => MenuEntry[];
}

const Context = createContext<WikiActs | null>(null);
export function useWiki() {
  const acts = useContext(Context);
  if (!acts) throw new Error("useWiki outside the wiki");
  return acts;
}

/** What is done to the wiki's folders and pages from its list, its places and a page, each dialog drawn once. */
export function WikiActions({
  pages,
  folders,
  root,
  place,
  newPage,
  leave,
  children,
}: Pick<WikiActs, "folders" | "root" | "newPage" | "leave"> & {
  pages: WikiPageSummary[];
  place: WikiPlace;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const navigate = useNavigate();
  const [open, setOpen] = useState<Open | null>(null);
  const writes = can(org, "edit_wiki");
  const shares = writes && can(org, "manage_roles");
  const close = () => setOpen(null);
  const go = (to: WikiPlace) =>
    to.at === "page"
      ? navigate({ to: "/org/$orgId/wiki/$slug", params: { orgId: org.id, slug: to.slug } })
      : navigate({ to: "/org/$orgId/wiki", params: { orgId: org.id }, search: searchOf(to) });

  const acts = useMemo<WikiActs>(() => {
    const item = (id: string, label: string, icon: "document" | "drive" | "edit" | "link", run: () => void) =>
      ({ kind: "item", id, label, icon, run }) satisfies MenuEntry;
    const trash = (run: () => void) =>
      ({ kind: "item", id: "delete", label: t("wiki.delete"), icon: "trash", danger: true, run }) satisfies MenuEntry;
    const access = (of: AccessOf) =>
      ({
        kind: "item",
        id: "access",
        label: t("wiki.audience"),
        icon: "audiencePeople",
        run: () => setOpen({ what: "access", of }),
      }) satisfies MenuEntry;
    const line = { kind: "separator" } satisfies MenuEntry;
    return {
      writes,
      shares,
      folders,
      root,
      newPage,
      leave,
      open: setOpen,
      folderMenu: (folder) =>
        writes
          ? [
              item("new-page", t("wiki.newPageHere"), "document", () => newPage(folder)),
              item("new-folder", t("wiki.newFolderHere"), "drive", () =>
                setOpen({ what: "place", placing: { kind: "new", parent: folder } }),
              ),
              line,
              ...(shares ? [access({ folder })] : []),
              item("move", t("wiki.renameOrMove"), "edit", () =>
                setOpen({ what: "place", placing: { kind: "folder", folder } }),
              ),
              line,
              trash(() => setOpen({ what: "delete", folder })),
            ]
          : [],
      pageMenu: (page) => [
        item(
          "copy-link",
          t("wiki.copyLink"),
          "link",
          () => void copyText(`[[${page.title}]]`, () => toast.show(t("wiki.linkCopied", { title: page.title }))),
        ),
        ...(writes
          ? [
              ...(shares ? [access({ page })] : []),
              item("move", t("wiki.renameOrMove"), "edit", () =>
                setOpen({ what: "place", placing: { kind: "page", page } }),
              ),
              line,
              trash(() => setOpen({ what: "delete-page", page })),
            ]
          : []),
      ],
    };
  }, [writes, shares, folders, root, newPage, leave, t, toast]);

  /** A deleted folder's place, or a page in it, is gone: one goes to the wiki's home. */
  const inside = (folder: string) =>
    place.at === "folder"
      ? inFolder(place, folder)
      : place.at === "page" && pages.some((p) => p.slug === place.slug && inFolder(p, folder));
  const count = open?.what === "delete" ? pagesIn(folderAt(root, open.folder) ?? root).length : 0;
  return (
    <Context value={acts}>
      {children}
      {open?.what === "place" && (
        <WikiPlaceDialog
          placing={open.placing}
          place={place}
          onGo={(to) => {
            leave();
            void go(to);
          }}
          onClose={close}
        />
      )}
      {open?.what === "access" && <WikiAccessDialog key={accessKey(open.of)} of={open.of} onClose={close} />}
      {open?.what === "delete" && (
        <WikiBulkDeleteDialog
          target={{ folder: open.folder }}
          count={count}
          what={{ kind: "folder", name: open.folder }}
          onClose={close}
          onDone={() => inside(open.folder) && void go({ at: "home" })}
        />
      )}
      {open?.what === "delete-page" && (
        <WikiBulkDeleteDialog
          target={{ ids: [open.page.id] }}
          count={1}
          what={{ kind: "page", name: open.page.title }}
          onClose={close}
          onDone={() => place.at === "page" && place.slug === open.page.slug && void go({ at: "home" })}
        />
      )}
    </Context>
  );
}

type Rest = Omit<ComponentProps<"a">, "href" | "ref" | "onClick">;

/**
 * A link to a place in the wiki. Pressed, it also ends what is being written and closes the list, being there already
 * or not.
 */
export function WikiLink({ to, ...rest }: { to: WikiPlace } & Rest) {
  const { org } = useOrg();
  const { leave } = useWiki();
  if (to.at === "page") {
    return <Link to="/org/$orgId/wiki/$slug" params={{ orgId: org.id, slug: to.slug }} onClick={leave} {...rest} />;
  }
  return (
    <Link
      to="/org/$orgId/wiki"
      params={{ orgId: org.id }}
      search={searchOf(to)}
      activeOptions={{ exact: true, includeSearch: true }}
      onClick={leave}
      {...rest}
    />
  );
}
