import type { Plugin } from "vite";

/** Where index.html's inline script takes the workspace's files: empty in development, where it preloads nothing. */
export const WORKSPACE_FILES = "/* WORKSPACE_FILES */ {}";

/** What opens on a workspace's address: its frame, then a channel's or a direct message's page. */
const PAGES = {
  org: /\/routes\/org\.\$orgId\.tsx(?:\?.*)?$/,
  c: /\/pages\/ChannelPage\.tsx$/,
  dm: /\/pages\/DmPage\.tsx$/,
};

interface Chunk {
  type: string;
  fileName: string;
  isDynamicEntry?: boolean;
  facadeModuleId?: string | null;
  imports?: string[];
  viteMetadata?: { importedCss: Set<string> };
}

/**
 * Each page's scripts and styles that `html` doesn't already load; a conversation's leave out the frame's too, and what
 * `dialogs` (module ids) open with leaves out all of theirs.
 */
export function workspaceFiles(
  html: string,
  bundle: Record<string, unknown>,
  dialogs: ReadonlySet<string> = new Set(),
): Record<keyof typeof PAGES | "later", string[]> {
  const chunks = Object.values(bundle as Record<string, Chunk>).filter((out) => out.type === "chunk");
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const filesOf = (opens: (id: string) => boolean, there: (file: string) => boolean) => {
    const names = new Set(
      chunks.filter((c) => c.isDynamicEntry && opens(c.facadeModuleId ?? "")).map((c) => c.fileName),
    );
    const styles = new Set<string>();
    for (const name of names) {
      for (const dep of byName.get(name)?.imports ?? []) names.add(dep);
      for (const css of byName.get(name)?.viteMetadata?.importedCss ?? []) styles.add(css);
    }
    return [...names, ...styles].filter((file) => !there(file));
  };
  const org = filesOf(
    (id) => PAGES.org.test(id),
    (file) => html.includes(file),
  );
  const there = (file: string) => html.includes(file) || org.includes(file);
  const c = filesOf((id) => PAGES.c.test(id), there);
  const dm = filesOf((id) => PAGES.dm.test(id), there);
  const later = filesOf(
    (id) => dialogs.has(id),
    (file) => there(file) || c.includes(file) || dm.includes(file),
  );
  return { org, c, dm, later };
}

/**
 * Someone back in their workspace loads its files beside the app's own, not after the session's answer picks the page:
 * the built index.html gets their names, and its inline script asks for them on a workspace's address. The files of what
 * opens on a click (`lazyDialog`) go with them, for the workspace to fetch once it is quiet (src/lib/lazy-dialog.ts).
 */
export function preloadWorkspaceFiles(): Plugin {
  let base = "/";
  /** The modules that open something with `lazyDialog`, then what they open. */
  const openers = new Set<string>();
  const dialogs = new Set<string>();
  return {
    name: "agentes:preload-workspace",
    apply: "build",
    configResolved(config) {
      base = config.base;
    },
    transform: {
      order: "pre",
      handler(code, id) {
        if (code.includes("= lazyDialog(")) openers.add(id);
      },
    },
    buildEnd() {
      for (const id of openers)
        for (const opened of this.getModuleInfo(id)?.dynamicallyImportedIds ?? []) dialogs.add(opened);
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        if (!html.includes(WORKSPACE_FILES)) return html;
        const files = Object.entries(workspaceFiles(html, ctx.bundle ?? {}, dialogs));
        const at = Object.fromEntries(files.map(([page, list]) => [page, list.map((file) => base + file)]));
        return html.replace(WORKSPACE_FILES, JSON.stringify(at).replaceAll("$", "$$$$"));
      },
    },
  };
}
