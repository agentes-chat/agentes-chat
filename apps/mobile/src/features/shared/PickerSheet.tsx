import { markTerms } from "@agenteschat/client/lib/search-filters";
import { matchesWords } from "@agenteschat/ui/search";
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type LayoutChangeEvent, Platform, StyleSheet, View } from "react-native";
import {
  createTray,
  GROUPED_ROW,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  haptics,
  Icon,
  type IconName,
  SearchField,
  SHEET_GAP,
  Sheet,
  SheetTitle,
  Text,
  type Tray,
  trayInFront,
} from "@/ui";
import { AgentFace, Face } from "./Face";
import { useColors } from "./hooks";
import { ActionList } from "./parts";
import { sectionsOf } from "./picker-sections";
import { setSheetUp } from "./sheet-up";

/**
 * What leads an option: a person's photo (or initial), an agent's living face, a line icon, a service's or a maker's
 * logo in the icon's place, a mark of the caller's own (a widget kind's glyph), or nothing.
 */
export type PickLeading =
  | { kind: "person"; userId: string }
  | { kind: "agent"; agentId: string }
  | { kind: "icon"; name: IconName }
  | { kind: "logo"; logo: ReactNode }
  | { kind: "node"; node: ReactNode };

export interface PickOption {
  key: string;
  label: string;
  /** A quieter line under it: a person's or an agent's role, a computer's state ("Desligado"). */
  sub?: string | undefined;
  /** Lines `sub` may take when it is a sentence that must be read whole (0: as many as it takes); one when left out. */
  subLines?: number | undefined;
  /** The same for the label: a name told from the next one by its end (an AI account's). */
  labelLines?: number | undefined;
  leading?: PickLeading | undefined;
  /** Red, for the action menus that come here ("Apagar conta"). */
  destructive?: boolean | undefined;
  /** Its level in a tree (a folder picker): a guide line per level. Flat while the person searches. */
  depth?: number | undefined;
  /** The header of the group it opens and the ones after it share (an AI account's "Suas", "Do time"). */
  section?: string | undefined;
  /** Listed but not pickable (an account it can't think with): faint, its `sub` saying why. */
  disabled?: boolean | undefined;
  /** A short fact on the right, faint ("88%"). */
  value?: string | undefined;
  /** More words the search finds it by, never shown (an account's maker: "Claude"). */
  keywords?: string | undefined;
}

export interface PickAsk {
  title: string;
  /** One quiet line under the title, when the choice needs saying what it changes. */
  note?: string | undefined;
  options: readonly PickOption[];
  /** The one in use: checked. */
  value?: string | null | undefined;
  /** A search field over the list; on its own from `SEARCH_FROM` options. */
  search?: boolean | undefined;
  /** A switch under the options that changes what a pick does ("Para todos os agentes do workspace"), off at first. */
  toggle?: { label: string; onChange: (on: boolean) => void } | undefined;
  /** The one in use lit and in semibold instead of a check (the AI choice's selects: no column of checks). */
  lit?: boolean | undefined;
}

const ANDROID = Platform.OS === "android";

/** From this many options the list gets its search field (people, languages, times, zones). */
const SEARCH_FROM = 9;
/** Faces stay alive in a short list; a long one draws them still, as long lists do everywhere. */
const LIVE_UP_TO = 12;
/**
 * A list with a search rests at 70% of the screen whatever matches, so it never jumps at a keystroke or collapses
 * when nothing does; while the person types it takes the whole screen, the list's room above the keyboard.
 */
const SEARCH_DETENTS = [0.7, 1];
const TYPING_DETENTS = [1];
/** The check on the action in use. */
const CHECK = 18;

/**
 * A pick, felt: iOS ticks as an option is chosen; Android's lists give a pick no vibration (its press is the row's
 * ripple).
 */
const pickTick = () => {
  if (!ANDROID) haptics.selection();
};

type Pending = PickAsk & { mode: "pick" | "actions"; done: (key: string | null) => void };

let present: ((ask: Pending) => void) | null = null;

/**
 * One choice in the app's own sheet (never the system's alert list): the title in the sheet's head, an optional line
 * under it and a search field when the list is long, then the options, where each shows who or what it is (a face, a
 * photo, an icon), a quieter line, and the check on the one in use. Asked from inside a sheet it is that sheet's next
 * page, with a way back. Resolves with the chosen key, or null when the person goes back or closes it. The row's value
 * changes at once: the promise resolves on the pick, while the list goes.
 */
export function pickOne(ask: PickAsk): Promise<string | null> {
  return new Promise((resolve) => {
    if (!present) {
      resolve(null);
      return;
    }
    present({ ...ask, mode: "pick", done: resolve });
  });
}

/**
 * A short menu of actions in the app's own sheet, on every system (never the system's action sheet or an alert's
 * buttons): the title, then the actions as a list, each with its icon when the caller gives one, as a
 * conversation's "…" is. Asked from inside a sheet it is that sheet's next page. The action runs once the menu is gone,
 * so what it presents next (an alert, the photo library) never lands under it. False when no host is mounted, and the
 * caller keeps its own fallback.
 */
export function showActionSheet(
  title: string,
  actions: readonly {
    label: string;
    /** What it does, or the choice it changes as it is now, under its name, read whole. */
    sub?: string | undefined;
    icon?: IconName | undefined;
    destructive?: boolean | undefined;
    checked?: boolean | undefined;
    /** Listed but not pickable: faint, its `sub` saying why, readable. */
    disabled?: boolean | undefined;
    onPress: () => void;
  }[],
  /** One quiet line under the title. */
  note?: string,
): boolean {
  if (!present) return false;
  const options = actions.map((a, i) => ({
    key: String(i),
    label: a.label,
    sub: a.sub,
    destructive: a.destructive,
    ...(a.disabled ? { disabled: true } : {}),
    ...(a.icon ? { leading: { kind: "icon" as const, name: a.icon } } : {}),
  }));
  const checkedAt = actions.findIndex((a) => a.checked);
  present({
    title,
    note,
    options,
    value: checkedAt >= 0 ? String(checkedAt) : null,
    mode: "actions",
    done: (key) => {
      if (key !== null) actions[Number(key)]?.onPress();
    },
  });
  return true;
}

/** Whether a list is long enough to be searched, or said to be. */
const searchedOf = (ask: Pending) => ask.mode === "pick" && (ask.search ?? ask.options.length >= SEARCH_FROM);

/**
 * Asked from inside a tray: its next page, gone back from as it is answered. A pick changes its row now, an action runs
 * once the page is gone, and a page left with no answer is a no.
 */
function askIn(tray: Tray, ask: Pending) {
  let answer: string | null = null;
  const pick = (key: string) => {
    if (answer !== null) return;
    answer = key;
    if (ask.mode === "pick") ask.done(key);
    tray.back();
  };
  tray.push(<PickList ask={ask} onPick={pick} steady />, () => {
    if (answer === null || ask.mode === "actions") ask.done(answer);
  });
}

/** The host of `pickOne` and `showActionSheet`, mounted once at the app's root. */
export function PickerHost() {
  const [ask, setAsk] = useState<Pending | null>(null);
  // Which ask it is: the next one starts with a list of its own.
  const [turn, setTurn] = useState(0);
  const [open, setOpen] = useState(false);
  const [typing, setTyping] = useState(false);
  const [tray] = useState(createTray);
  // What happens once the sheet is gone: an action menu's action, or a cancelled pick's null.
  const after = useRef<(() => void) | null>(null);
  const current = useRef<Pending | null>(null);

  useEffect(() => {
    present = (next) => {
      const front = trayInFront();
      if (front && front !== tray) {
        askIn(front, next);
        return;
      }
      // A second ask while one shows: the first one is cancelled; an action still waiting for the last sheet to leave
      // runs now rather than under the new one.
      current.current?.done(null);
      const waiting = after.current;
      after.current = null;
      waiting?.();
      current.current = next;
      setTyping(false);
      setAsk(next);
      setTurn((n) => n + 1);
      setOpen(true);
    };
    return () => {
      present = null;
    };
  }, [tray]);

  useEffect(() => setSheetUp(open), [open]);

  const finish = (key: string | null) => {
    const pending = current.current;
    if (!pending) return;
    current.current = null;
    // A pick changes its row now; an action waits for the sheet to be gone (it may present something).
    if (pending.mode === "pick" || key === null) pending.done(key);
    else after.current = () => pending.done(key);
    setOpen(false);
  };

  return (
    <Sheet
      open={open}
      onClose={() => finish(null)}
      tray={tray}
      {...(ask && searchedOf(ask) ? { detents: typing ? TYPING_DETENTS : SEARCH_DETENTS } : {})}
      onGone={() => {
        const run = after.current;
        after.current = null;
        // A new ask may have come while this one left: it keeps its list.
        if (!current.current) setAsk(null);
        run?.();
      }}
    >
      {ask ? <PickList key={turn} ask={ask} onPick={finish} onTyping={setTyping} /> : null}
    </Sheet>
  );
}

/** The question and what can be picked, on a sheet of its own or as a page of the one it was asked from. */
function PickList({
  ask,
  onPick,
  onTyping,
  steady = false,
}: {
  ask: Pending;
  onPick: (key: string) => void;
  /** The search has the keyboard, or gave it back. */
  onTyping?: (typing: boolean) => void;
  /** On a sheet as tall as its content: a list being searched keeps the height it opened at. */
  steady?: boolean;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const [query, setQuery] = useState("");
  const [toggled, setToggled] = useState(false);
  const [height, setHeight] = useState(0);
  const { options } = ask;
  const searchable = searchedOf(ask);
  const typed = query.trim();
  // Every typed word, accents and case aside, in the option's name or its line (as the app's other pickers search).
  const shown = useMemo(
    () =>
      typed ? options.filter((o) => matchesWords(`${o.label} ${o.sub ?? ""} ${o.keywords ?? ""}`, typed)) : options,
    [options, typed],
  );
  const live = options.length <= LIVE_UP_TO;
  const head = ask.title ? (
    <SheetTitle
      title={ask.title}
      subtitle={ask.note}
      under={
        searchable ? (
          <SearchField
            value={query}
            onChangeText={setQuery}
            onFocus={() => onTyping?.(true)}
            onBlur={() => onTyping?.(false)}
            placeholder={t("mobile.search.placeholder")}
            accessibilityLabel={t("mobile.search.placeholder")}
            returnKeyType="search"
          />
        ) : undefined
      }
    />
  ) : null;

  if (ask.mode === "actions")
    return (
      <>
        {head}
        <ActionList
          items={options.map((o) => ({
            key: o.key,
            label: o.label,
            ...(o.leading?.kind === "icon" ? { icon: o.leading.name } : {}),
            ...(o.destructive ? { danger: true } : {}),
            ...(o.disabled ? { disabled: true } : {}),
            ...(o.sub ? { hint: o.sub } : {}),
            // The one in use, in a menu that is a short choice (a template, a level).
            ...(ask.value != null && o.key === ask.value
              ? { trailing: <Icon name="check" size={CHECK} color={c.ink} /> }
              : {}),
            onPress: () => {
              pickTick();
              onPick(o.key);
            },
          }))}
        />
      </>
    );
  const keep = steady && searchable;
  return (
    <>
      {head}
      <View
        style={[styles.list, keep ? { minHeight: height } : null]}
        {...(keep && height === 0
          ? { onLayout: (e: LayoutChangeEvent) => setHeight(e.nativeEvent.layout.height) }
          : {})}
      >
        {sectionsOf(shown).map((group) => (
          <Fragment key={group.key}>
            {group.title ? <GroupedHeader>{group.title}</GroupedHeader> : null}
            <GroupedList>
              {group.options.map((o) => {
                const picked = ask.value != null && o.key === ask.value;
                const lead = o.leading;
                return (
                  <GroupedRow
                    key={o.key}
                    label={o.label}
                    {...(typed
                      ? { labelParts: markTerms(o.label, [typed]) }
                      : ask.lit && picked
                        ? { labelParts: [{ text: o.label, mark: true }] }
                        : {})}
                    {...(o.sub ? { sub: o.sub } : {})}
                    {...(o.subLines !== undefined ? { subLines: o.subLines } : {})}
                    {...(o.labelLines !== undefined ? { labelLines: o.labelLines } : {})}
                    {...(o.value ? { value: o.value } : {})}
                    {...(o.depth && !typed ? { depth: o.depth, labelLines: 0 } : {})}
                    {...(lead?.kind === "icon" ? { icon: lead.name } : {})}
                    {...(lead?.kind === "logo" ? { logo: lead.logo } : {})}
                    {...(lead?.kind === "person"
                      ? { leading: <Face who={{ type: "person", id: lead.userId }} size={GROUPED_ROW.lead} /> }
                      : lead?.kind === "agent"
                        ? { leading: <AgentFace agentId={lead.agentId} size={GROUPED_ROW.lead} framed live={live} /> }
                        : lead?.kind === "node"
                          ? { leading: lead.node }
                          : {})}
                    danger={Boolean(o.destructive)}
                    {...(ask.lit ? { selected: picked } : { checked: picked })}
                    faint={Boolean(o.disabled)}
                    disabled={Boolean(o.disabled)}
                    onPress={() => {
                      pickTick();
                      onPick(o.key);
                    }}
                  />
                );
              })}
            </GroupedList>
          </Fragment>
        ))}
        {shown.length === 0 ? (
          <Text variant="subhead" tone="muted" style={styles.empty}>
            {t("common.noMatch", { q: typed })}
          </Text>
        ) : null}
      </View>
      {ask.toggle ? (
        <View style={styles.toggle}>
          <GroupedList>
            <GroupedRow
              label={ask.toggle.label}
              toggle={toggled}
              onPress={() => {
                const on = !toggled;
                setToggled(on);
                ask.toggle?.onChange(on);
              }}
            />
          </GroupedList>
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  // Its groups stand as far apart as any two blocks of a sheet.
  list: { gap: SHEET_GAP },
  empty: { textAlign: "center", paddingVertical: 24 },
  // 24 under the list: the body's own 12 between them and 12 more.
  toggle: { marginTop: 12 },
});
