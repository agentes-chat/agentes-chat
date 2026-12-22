import { Popover as RPopover, Tabs as RTabs } from "radix-ui";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { customEmojiCode } from "../custom-emoji";
import { cx } from "../cx";
import {
  EMOJI_CATEGORIES,
  EMOJIS,
  type EmojiCategoryId,
  type EmojiEntry,
  emojiEntry,
  searchEmoji,
} from "../emoji-data";
import { Icon } from "../icons/Icon";
import { Button } from "./Button";
import { CustomEmoji } from "./CustomEmoji";
import { Tabs } from "./Tabs";

export interface EmojiPickerLabels {
  /** Accessible name of the picker ("Emojis"). */
  dialog: string;
  /** Search box label and placeholder ("Buscar emoji"). */
  search: string;
  /** "Nenhum emoji encontrado". */
  noResults: string;
  /** "Usados recentemente". */
  recent: string;
  /** "Resultados". */
  results: string;
  categories: Record<EmojiCategoryId, string>;
}

/** Emoji per row in the grid (arrow keys move by this much up and down). */
export const EMOJI_COLUMNS = 8;
const COLUMN_KEYS = Array.from({ length: EMOJI_COLUMNS }, (_, i) => `c${i}`);
const RECENT_KEY = "agentes:emoji-recent";
const RECENT_MAX = 16;

/** The last emoji picked here (this browser), newest first; empty when storage is off. */
export function readRecentEmoji(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(RECENT_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((e): e is string => typeof e === "string").slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function rememberEmoji(emoji: string) {
  try {
    const next = [emoji, ...readRecentEmoji().filter((e) => e !== emoji)].slice(0, RECENT_MAX);
    globalThis.localStorage?.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Private mode or storage blocked: recents just aren't kept.
  }
}

/** One of the workspace's own emoji in the picker (ADR 0329): picked as its code, `:name:`. */
export interface PickerCustomEmoji {
  name: string;
  url: string;
}

/** The workspace's own emoji, the picker's first section, and for its admins the way to manage them. */
export interface PickerCustomSection {
  /** "Personalizados". */
  label: string;
  items: readonly PickerCustomEmoji[];
  /** Admins: "Gerenciar emojis", which opens Settings. */
  manage?: { label: string; onSelect: () => void };
}

/** A cell of the grid: a unicode emoji, or a workspace's own (`url`), picked as `code`. */
interface Cell {
  code: string;
  name: string;
  url?: string;
}

interface Section {
  id: string;
  label: string;
  items: Cell[];
}

const CUSTOM_SECTION = "custom";
const NO_CUSTOM: readonly PickerCustomEmoji[] = [];
const unicodeCell = (e: EmojiEntry): Cell => ({ code: e.emoji, name: e.name });
const customCell = (e: PickerCustomEmoji): Cell => ({ code: customEmojiCode(e.name), name: e.name, url: e.url });

/** The workspace's emoji whose name holds every word of the query ("party par" finds `party_parrot`). */
function searchCustom(query: string, items: readonly PickerCustomEmoji[]): PickerCustomEmoji[] {
  const words = query.trim().toLowerCase().replace(/:/g, "").split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return items.filter((e) => words.every((w) => e.name.includes(w)));
}

const chunk = <T,>(list: T[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

/**
 * The emoji panel: a search box, category tabs, and the emoji in grids
 * (one per category, "recently used" first, the workspace's own above them). Arrow keys move in the grid,
 * Home/End jump to the row's ends, Enter picks; ArrowDown from the search
 * box enters the grid.
 */
export function EmojiPicker({
  labels,
  onPick,
  autoFocus = true,
  className,
  custom,
}: {
  labels: EmojiPickerLabels;
  /** A unicode emoji, or `:name:` for one of the workspace's own. */
  onPick: (emoji: string) => void;
  /** The search box takes the focus as it shows (not when its tab was chosen with the keyboard). */
  autoFocus?: boolean;
  className?: string;
  /** The workspace's own emoji (ADR 0329); none: the picker as before. */
  custom?: PickerCustomSection;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [recent] = useState(readRecentEmoji);
  const [active, setActive] = useState(0);
  const grid = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const customItems = custom?.items ?? NO_CUSTOM;
  const firstCustom = customItems[0];

  const sections: Section[] = useMemo(() => {
    if (query.trim()) {
      const items = [...searchCustom(query, customItems).map(customCell), ...searchEmoji(query).map(unicodeCell)];
      return [{ id: "results", label: labels.results, items }];
    }
    const byCode = new Map(customItems.map((e) => [customEmojiCode(e.name), e]));
    // A recent one of the workspace's that was deleted since is left out.
    const recentItems = recent.flatMap((code) => {
      const own = byCode.get(code);
      if (own) return [customCell(own)];
      const entry = emojiEntry(code);
      return entry ? [unicodeCell(entry)] : [];
    });
    return [
      ...(customItems.length > 0 && custom
        ? [{ id: CUSTOM_SECTION, label: custom.label, items: customItems.map(customCell) }]
        : []),
      ...(recentItems.length > 0 ? [{ id: "recent", label: labels.recent, items: recentItems }] : []),
      ...EMOJI_CATEGORIES.map((c) => ({
        id: c,
        label: labels.categories[c],
        items: EMOJIS.filter((e) => e.category === c).map(unicodeCell),
      })),
    ];
  }, [query, recent, labels, custom, customItems]);

  // Rows across every section, each cell with its flat index (for roving focus).
  const layout = useMemo(() => {
    let n = 0;
    const rows: { section: string; cells: { entry: Cell; index: number }[] }[] = [];
    for (const s of sections) {
      for (const row of chunk(s.items, EMOJI_COLUMNS)) {
        rows.push({ section: s.id, cells: row.map((entry) => ({ entry, index: n++ })) });
      }
    }
    return { rows, count: n };
  }, [sections]);
  const current = Math.min(active, Math.max(0, layout.count - 1));

  const focusCell = (index: number) => {
    setActive(index);
    grid.current?.querySelector<HTMLButtonElement>(`[data-index="${index}"]`)?.focus();
    grid.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView?.({ block: "nearest" });
  };

  const pick = (emoji: string) => {
    rememberEmoji(emoji);
    onPick(emoji);
  };

  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const r = layout.rows.findIndex((row) => row.cells.some((c) => c.index === current));
    const row = layout.rows[r];
    if (!row) return;
    const col = row.cells.findIndex((c) => c.index === current);
    const at = (ri: number, ci: number) => {
      const target = layout.rows[ri];
      return target ? (target.cells[Math.min(ci, target.cells.length - 1)]?.index ?? null) : null;
    };
    let next: number | null = null;
    if (e.key === "ArrowRight") next = Math.min(current + 1, layout.count - 1);
    else if (e.key === "ArrowLeft") next = Math.max(current - 1, 0);
    else if (e.key === "ArrowDown") next = at(r + 1, col);
    else if (e.key === "ArrowUp") {
      if (r === 0) {
        e.preventDefault();
        search.current?.focus();
        return;
      }
      next = at(r - 1, col);
    } else if (e.key === "Home") next = e.ctrlKey ? 0 : (row.cells[0]?.index ?? null);
    else if (e.key === "End") next = e.ctrlKey ? layout.count - 1 : (row.cells.at(-1)?.index ?? null);
    else return;
    e.preventDefault();
    if (next !== null) focusCell(next);
  };

  const jumpTo = (section: string) => {
    setQuery("");
    const first = layout.rows.find((row) => row.section === section)?.cells[0]?.index;
    requestAnimationFrame(() => {
      const heading = grid.current?.querySelector<HTMLElement>(`[data-section="${section}"]`);
      heading?.scrollIntoView?.({ block: "start" });
      if (first !== undefined) setActive(first);
    });
  };

  return (
    <div className={cx("ac-emoji", className)}>
      <div className="ac-emoji__search">
        <Icon name="search" size={16} />
        <input
          ref={search}
          type="search"
          aria-label={labels.search}
          placeholder={labels.search}
          value={query}
          // biome-ignore lint/a11y/noAutofocus: the picker opens to search
          autoFocus={autoFocus}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" && layout.count > 0) {
              e.preventDefault();
              focusCell(0);
            } else if (e.key === "Enter" && query.trim()) {
              e.preventDefault();
              const first = layout.rows[0]?.cells[0]?.entry;
              if (first) pick(first.code);
            }
          }}
        />
      </div>
      {!query.trim() && (
        <div className="ac-emoji__tabs">
          {custom && firstCustom && (
            <button
              type="button"
              className="ac-emoji__tab"
              aria-label={custom.label}
              title={custom.label}
              tabIndex={-1}
              onClick={() => jumpTo(CUSTOM_SECTION)}
            >
              <span aria-hidden="true">
                <CustomEmoji name={firstCustom.name} url={firstCustom.url} />
              </span>
            </button>
          )}
          {EMOJI_CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              className="ac-emoji__tab"
              aria-label={labels.categories[c]}
              title={labels.categories[c]}
              tabIndex={-1}
              onClick={() => jumpTo(c)}
            >
              <span aria-hidden="true">{EMOJIS.find((e) => e.category === c)?.emoji}</span>
            </button>
          ))}
        </div>
      )}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: arrow keys between the emoji buttons of every grid */}
      <div className="ac-emoji__scroll" ref={grid} onKeyDown={onGridKey}>
        {layout.count === 0 && (
          <p className="ac-emoji__empty" role="status">
            {labels.noResults}
          </p>
        )}
        {sections.map((s) =>
          s.items.length === 0 ? null : (
            <div key={s.id} className="ac-emoji__section">
              <div className="ac-emoji__heading" id={`${id}-${s.id}`} data-section={s.id}>
                {s.label}
              </div>
              {/* biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: the ARIA grid pattern (arrow keys move between cells) */}
              <table role="grid" aria-labelledby={`${id}-${s.id}`} className="ac-emoji__grid">
                {/* The columns are set here, not by the first row: a section of fewer emoji than a row keeps the
                    cells' width and starts on the left, instead of spreading them across the row. */}
                <colgroup>
                  {COLUMN_KEYS.map((k) => (
                    <col key={k} />
                  ))}
                </colgroup>
                <tbody>
                  {layout.rows
                    .filter((row) => row.section === s.id)
                    .map((row) => (
                      <tr key={row.cells[0]?.index}>
                        {row.cells.map(({ entry, index }) => (
                          <td key={`${s.id}-${entry.code}`}>
                            <button
                              type="button"
                              className="ac-emoji__cell"
                              data-index={index}
                              tabIndex={index === current ? 0 : -1}
                              aria-label={entry.url ? entry.code : entry.name}
                              title={entry.url ? entry.code : entry.name}
                              onFocus={() => setActive(index)}
                              onClick={() => pick(entry.code)}
                            >
                              {entry.url ? <CustomEmoji name={entry.name} url={entry.url} /> : entry.code}
                            </button>
                          </td>
                        ))}
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          ),
        )}
      </div>
      {custom?.manage && (
        <div className="ac-emoji__manage">
          <Button variant="ghost" size="sm" icon="settings" onClick={custom.manage.onSelect}>
            {custom.manage.label}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * Another tab of the picker beside Emojis (the composer's GIFs and stickers, ADR 0091). `render` draws its panel:
 * `close` closes the picker (a pick that sends), `autoFocus` says the picker just opened on it.
 */
export interface PickerTab {
  id: string;
  label: string;
  render: (ctx: { close: () => void; autoFocus: boolean }) => ReactNode;
}

const TAB_KEY = "agentes:picker-tab";

/** The picker's tab last used in this browser, when it is still one of `ids` (else Emojis). */
function readPickerTab(ids: string[]): string {
  try {
    const saved = globalThis.localStorage?.getItem(TAB_KEY);
    return saved && ids.includes(saved) ? saved : "emoji";
  } catch {
    return "emoji";
  }
}

function rememberPickerTab(id: string) {
  try {
    globalThis.localStorage?.setItem(TAB_KEY, id);
  } catch {
    // Private mode or storage blocked: it opens on Emojis.
  }
}

/**
 * One picker with tabs: Emojis first (today's picker), then `tabs`. It opens on the tab last used here. Only the
 * panel it opens on takes the focus; a tab chosen with the arrows keeps it on the tabs.
 */
function TabbedPicker({
  labels,
  tabs,
  tabsLabel,
  onPick,
  close,
  custom,
}: {
  labels: EmojiPickerLabels;
  tabs: PickerTab[];
  tabsLabel: string;
  onPick: (emoji: string) => void;
  close: () => void;
  custom?: PickerCustomSection;
}) {
  const ids = ["emoji", ...tabs.map((t) => t.id)];
  const [tab, setTab] = useState(() => readPickerTab(ids));
  // True while the first panel mounts: the panel of a tab chosen later leaves the focus on the tabs.
  const [autoFocus, setAutoFocus] = useState(true);
  useEffect(() => setAutoFocus(false), []);
  return (
    <Tabs
      value={tab}
      onValueChange={(next) => {
        setTab(next);
        rememberPickerTab(next);
      }}
      items={[{ value: "emoji", label: labels.dialog }, ...tabs.map((t) => ({ value: t.id, label: t.label }))]}
      label={tabsLabel}
      variant="segmented"
    >
      <RTabs.Content value="emoji" className="ac-picker__panel">
        <EmojiPicker
          labels={labels}
          autoFocus={autoFocus}
          custom={custom}
          onPick={(emoji) => {
            onPick(emoji);
            close();
          }}
        />
      </RTabs.Content>
      {tabs.map((t) => (
        <RTabs.Content key={t.id} value={t.id} className="ac-picker__panel">
          {t.render({ close, autoFocus })}
        </RTabs.Content>
      ))}
    </Tabs>
  );
}

/**
 * The picker in a glass popover from `trigger` (Radix: Esc closes, focus
 * returns to the trigger unless `onCloseAutoFocus` takes it elsewhere).
 * Closes after a pick. With `tabs` it is one picker with tabs (Emojis first)
 * and `tabLabels` name it; without, the emoji picker alone (reactions).
 */
export function EmojiPickerPopover({
  trigger,
  labels,
  onPick,
  side = "top",
  align = "end",
  open: controlled,
  onOpenChange,
  onCloseAutoFocus,
  tabs,
  tabLabels,
  custom,
}: {
  /** A focusable element with an accessible name ("Reagir"). */
  trigger: ReactNode;
  labels: EmojiPickerLabels;
  onPick: (emoji: string) => void;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  /** More tabs after Emojis (the composer's GIFs and stickers). */
  tabs?: PickerTab[];
  /** With `tabs`: the picker's name ("Emojis, GIFs e figurinhas") and its tab list's. */
  tabLabels?: { dialog: string; tabs: string };
  /** The workspace's own emoji (ADR 0329), first in the Emojis panel; a pick of one is `:name:`. */
  custom?: PickerCustomSection;
}) {
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const setOpen = (o: boolean) => {
    setOwn(o);
    onOpenChange?.(o);
  };
  const tabbed = Boolean(tabs?.length);
  return (
    <RPopover.Root open={open} onOpenChange={setOpen}>
      <RPopover.Trigger asChild>{trigger}</RPopover.Trigger>
      <RPopover.Portal>
        <RPopover.Content
          className={cx("ac-menu ac-emoji-popover", tabbed && "ac-picker")}
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={16}
          role="dialog"
          aria-label={tabbed ? (tabLabels?.dialog ?? labels.dialog) : labels.dialog}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          {open &&
            (tabs && tabbed ? (
              <TabbedPicker
                labels={labels}
                tabs={tabs}
                tabsLabel={tabLabels?.tabs ?? labels.dialog}
                onPick={onPick}
                close={() => setOpen(false)}
                custom={custom}
              />
            ) : (
              <EmojiPicker
                labels={labels}
                custom={custom}
                onPick={(emoji) => {
                  onPick(emoji);
                  setOpen(false);
                }}
              />
            ))}
        </RPopover.Content>
      </RPopover.Portal>
    </RPopover.Root>
  );
}
