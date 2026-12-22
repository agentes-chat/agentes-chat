import { type ImageSource, useImage } from "expo-image";
import { Stack, useFocusEffect } from "expo-router";
import { createContext, type ReactNode, useCallback, useContext, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SearchBarCommands } from "react-native-screens";
import { PERF_BENCH } from "@/lib/perf-bench";
import { haptics } from "@/ui/haptics";
import { SearchSlot, type SearchSlotBar } from "@/ui/searchSlot";
import { StartPullContext } from "@/ui/start-pull";
import { rasterize } from "@/ui/tabIcons";
import { useTheme } from "@/ui/theme";
import { useMenu } from "../menu/control";
import { stage } from "../preview/stage";
import { type SearchWords, useSearchModel, useSearchPull } from "../search/model";
import { SearchBody } from "../search/SearchBody";
import { useLatest } from "../shared/parts";
import { openNew } from "../shared/tabHeader";
import { menuGlyph, plusGlyph } from "./glyphs";
import { useDocked } from "./here";
import type { DockPlace } from "./logic";
import { useDockedRoot } from "./SectionSheet";

/** What waits on you: a dot on the toolbar's menu button and in its words, and the Inbox's count in the menu. */
export const DockCounts = createContext<{ waiting: number }>({ waiting: 0 });

/** Where the tabs and their sheets stand: the app's, or a measuring build's preview under `/preview`. */
export const DockBase = createContext("");

/** A glyph of ours at the size the system's symbols have in its bars. */
const GLYPH_PT = 24;

/** One of our drawings as an image the toolbar takes, at the screen's scale (null while it loads, and if it can't). */
function useGlyph(svg: string) {
  const source = useMemo(() => {
    try {
      return rasterize(svg, GLYPH_PT);
    } catch {
      return null;
    }
  }, [svg]);
  return useImage((source ?? { uri: "" }) as ImageSource);
}

/**
 * A tab root, and on the iPhone where the system has Liquid Glass (`useDocked`, compact width) the system's own bottom
 * toolbar at its foot (expo-router's `Stack.Toolbar`), everything a thumb needs in one row, each on its own glass: the
 * menu under the home (`features/menu`: the workspaces and the places, a dot while something waits on you), the
 * system's search field (`Stack.SearchBar` in the toolbar's slot) and "New". The search answers in the root's own list
 * (`SearchSlot`): while it is on, the root's content gives way to the search's (`SearchBody`) under the folded title,
 * and leaving it gives the root back. Elsewhere (a wide window, Android, iOS before 26) the system's tab bar holds the
 * tabs and the root is as it is. The toolbar comes after the root's screen: the list stays the screen's first view (the
 * large title folds with it).
 */
export function SectionRoot({ section, children }: { section: DockPlace; children: ReactNode }) {
  return useDocked() ? <Docked section={section}>{children}</Docked> : children;
}

function Docked({ section, children }: { section: DockPlace; children: ReactNode }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { waiting } = useContext(DockCounts);
  const base = useContext(DockBase);
  const menu = useMenu();
  const lines = useGlyph(menuGlyph(false));
  const linesWaiting = useGlyph(menuGlyph(true));
  const plus = useGlyph(plusGlyph(colors.bg));
  // The sections' tabs are hidden here: one of their roots in focus lands on Chats with its sheet up.
  useDockedRoot(section, base);

  // The words are the system field's: it says what is typed, and is told when the search rewrites them (a chip
  // taken out of them, a recent search picked).
  const bar = useRef<SearchBarCommands>(null);
  const typed = useRef("");
  const [q, setQ] = useState("");
  const [searching, setSearching] = useState(false);
  const words = useMemo<SearchWords>(
    () => ({
      q,
      searching,
      setSearching,
      setQ: (next) => {
        setQ(next);
        if (next !== typed.current) {
          typed.current = next;
          bar.current?.setText(next);
        }
      },
      focus: () => bar.current?.focus(),
      blur: () => bar.current?.blur(),
    }),
    [q, searching],
  );
  const model = useSearchModel(words);
  // The bar's close ends the search as the X beside the field does: the field's words cleared, its cancel reported,
  // the keyboard down (`cancelSearch` deactivates the system's search), and the search over at once rather than when
  // the field's events arrive. The menu and "New" end it the same way.
  const end = useLatest(() => {
    bar.current?.cancelSearch();
    model.cancel();
  });
  // A measuring build's preview types and leaves the search with nobody at the screen: it leaves by the bar's close.
  useFocusEffect(
    useCallback(() => {
      if (!PERF_BENCH) return;
      stage.search = {
        focus: () => bar.current?.focus(),
        type: (text: string) => {
          typed.current = text;
          bar.current?.setText(text);
          model.change(text);
        },
        cancel: end,
      };
    }, [model, end]),
  );

  // A search left on this root is over, the system's field closed with it, before anything else opens.
  const openMenu = () => {
    if (model.active) end();
    haptics.light();
    menu?.open();
  };
  const create = () => {
    if (model.active) end();
    openNew();
  };
  // The button's name with what waits, in words ("Menu, 3 waiting for you"): a bare count after its name would not say
  // what it counts. The two are joined by each language's own separator.
  const name = t("mobile.menu.title");
  const menuLabel =
    waiting > 0
      ? t("mobile.menu.withWaiting", { label: name, waiting: t("mobile.mission.waitingYou", { count: waiting }) })
      : name;

  // The field's handlers keep one identity: expo-router registers the search bar's options anew whenever one changes.
  const onFocus = useCallback(() => setSearching(true), []);
  const onChangeText = useLatest((e: { nativeEvent: { text: string } }) => {
    // The words the field already has are no change. The X reports its cancel and the text it cleared together, and
    // both reach the app before it draws again: the text, read with the search as it was before the cancel, would
    // put back the filters the cancel took out.
    if (e.nativeEvent.text === typed.current) return;
    typed.current = e.nativeEvent.text;
    model.change(e.nativeEvent.text);
  });
  const onSearchButtonPress = useLatest(() => model.remember());
  // The search ends when the system's closes: its X (the cancel the field reports), or `onClose`, which our patch of
  // react-native-screens sends when the search controller is dismissed on its own, and when the field's editing has
  // ended with the controller no longer active. Either is expected to come with a close that skips the cancel (as iOS
  // 27's could with nothing typed), still to be seen on an iPhone. A blur alone ends nothing: the keyboard put away as
  // the list is dragged leaves the system's search on, its field in its search state, and the search's content stays
  // with it, words or none.
  const onClose = useLatest(() => model.cancel());
  // The search's own page always shows it; a root, while it is on.
  // Its shelves keep every drag: a pull there is nobody's (`features/menu`).
  const body = useMemo(
    () => (
      <StartPullContext value={null}>
        <SearchBody model={model} />
      </StartPullContext>
    ),
    [model],
  );
  // While it is in view a pull asks for its results again, in place of the root's (the list keeps its refresh control).
  const pull = useSearchPull(model);
  // While the search is on, the top bar is the search's (`LargeTitleScreen`): the tab's own name as its title and one
  // close at its leading side, where iOS puts a mode's close, none of the root's items. Kept as long as the search is
  // on, so the bar is set once as it comes and once as it goes, never while typing.
  const searchTitle = t("mobile.tabs.search");
  const closeLabel = t("mobile.common.close");
  const searchBar = useMemo<SearchSlotBar | null>(
    () =>
      model.active ? { title: searchTitle, close: { icon: "x", sf: "xmark", label: closeLabel, onPress: end } } : null,
    [model.active, searchTitle, closeLabel, end],
  );
  const slot = useMemo(
    () => ({ active: model.active || section === "search", body, bar: searchBar, pull }),
    [model.active, section, body, searchBar, pull],
  );
  return (
    <SearchSlot.Provider value={slot}>
      {children}
      <Stack.SearchBar
        ref={bar}
        placeholder={t("mobile.tabs.search")}
        // The toolbar's slot holds the field where the placement is integrated (UIKit's searchBarPlacementBarButtonItem).
        placement="integrated"
        // The top bar stays while the field is active (UISearchController hides it by default): it carries the
        // search's title and its close.
        hideNavigationBar={false}
        hideWhenScrolling={false}
        obscureBackground={false}
        autoCapitalize="none"
        onFocus={onFocus}
        onChangeText={onChangeText}
        onSearchButtonPress={onSearchButtonPress}
        onCancelButtonPress={onClose}
        onClose={onClose}
      />
      <Stack.Toolbar placement="bottom">
        <Stack.Toolbar.Button
          // Its own glass beside the field's.
          separateBackground
          image={waiting > 0 ? linesWaiting : lines}
          iconRenderingMode="template"
          accessibilityLabel={menuLabel}
          onPress={openMenu}
        />
        <Stack.Toolbar.SearchBarSlot />
        {/* The one strong button of the home, in the ink the app's main actions have. */}
        <Stack.Toolbar.Button
          separateBackground
          variant="prominent"
          tintColor={colors.ink}
          image={plus}
          iconRenderingMode="original"
          accessibilityLabel={t("mobile.new.title")}
          onPress={create}
        />
      </Stack.Toolbar>
    </SearchSlot.Provider>
  );
}
