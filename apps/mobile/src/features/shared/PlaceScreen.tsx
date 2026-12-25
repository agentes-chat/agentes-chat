import { type ReactNode, useCallback } from "react";
import type { SharedValue } from "react-native-reanimated";
import { PlaceSky, PlaceSkyBar } from "@/sky/PlaceSky";
import { SKY_HEAD } from "@/sky/pixel-sky";
import {
  type ArtPlace,
  type HeaderAction,
  LargeTitleScreen,
  type LargeTitleScreenProps,
  type PullPlace,
  RoomyPage,
} from "@/ui";
import { PullHand } from "../chats/PullAgent";
import { PlaceTitle } from "../menu/PlaceTitle";
import { useMenuFrame } from "../menu/PullToMenu";
import { useOrgId } from "./hooks";
import { useTabHeader } from "./tabHeader";

// One function each for good: a new one made the bar and the art be drawn again with every step of the list.
const sky = (at: ArtPlace) => <PlaceSky at={at} under={SKY_HEAD} />;
const skyBar = (at: ArtPlace) => <PlaceSkyBar at={at} under={SKY_HEAD} />;

export interface PlaceScreenProps
  extends Pick<LargeTitleScreenProps, "title" | "shows" | "grows" | "onScrollEnd" | "pastEnd"> {
  /** The place's own buttons in the bar, before what ends every place's. */
  actions?: HeaderAction[];
  /** What a pull reads again (`usePullRefresh`), and whether the last one brought it. */
  pull: NonNullable<LargeTitleScreenProps["pull"]> & { came: boolean };
  /**
   * The bar of a choice of rows in the place of its own (Agentes: how many are picked, and the way out), without you at
   * its end: what is picked is what the screen is about until it ends.
   */
  picking?: { title: ReactNode; actions: HeaderAction[] } | null;
  children?: ReactNode;
}

/**
 * A place of the app beside Conversas (Drive, Agentes, Caixa): the same head on all of them. The bar holds the menu's
 * glyph and the place's name, which fold as the list goes under them, and you at its end; behind it the sky, with the
 * right hand up from its cloud as the page is pulled; from its left edge the pull that uncovers the menu. What lives at
 * the place's top comes first in it (`CardStrip`), then the words over its list (`PlaceFilters`) and its roomy rows.
 */
export function PlaceScreen({ title, actions, pull, picking, children, ...list }: PlaceScreenProps) {
  const orgId = useOrgId();
  const header = useTabHeader();
  const frame = useMenuFrame();
  const own = useCallback((y: SharedValue<number>) => <PlaceTitle y={y} title={title} />, [title]);
  const { came } = pull;
  return (
    <RoomyPage>
      <LargeTitleScreen
        title={title}
        actions={picking ? picking.actions : actions ? [...actions, ...header.actions] : header.actions}
        tail={picking ? undefined : header.tail}
        barTitle={picking ? () => picking.title : own}
        // The sky stands behind the bar and goes with the list: the title is drawn with it.
        drawnTitle
        backdrop={sky}
        barGround={skyBar}
        pull={pull}
        pullArt={(at: PullPlace) => <PullHand at={at} came={came} />}
        frame={frame}
        of={orgId}
        {...list}
      >
        {children}
      </LargeTitleScreen>
    </RoomyPage>
  );
}
