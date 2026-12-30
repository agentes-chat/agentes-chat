import { useSegments } from "expo-router";
import { useFocusEffect } from "expo-router/react-navigation";
import { useCallback } from "react";
import type { SkyArtProps } from "@/sky/PlaceSky";
import { createValueStore, useValueOf } from "../chat/screen/hooks";

/**
 * What a screen starts with, for the line that stands over it (`CallTop`) to go on with: its sky, or a picture under a
 * light clock ("dark"). Null: the page's own color.
 */
type TopGround = SkyArtProps | "dark" | null;
const top = createValueStore<{ ground: TopGround; front: boolean } | null>(null);

/** The one of the screen in front, or of the one still in sight under a sheet. */
export function useTopGround(): TopGround {
  const told = useValueOf(top);
  const underSheet = (useSegments() as string[])[1] !== "(main)";
  return told && (told.front || underSheet) ? told.ground : null;
}

/** Said by the screen itself. */
export function useTellsTopGround(ground: TopGround) {
  useFocusEffect(
    useCallback(() => {
      const mine = { ground, front: true };
      top.set(mine);
      return () => {
        if (top.get() === mine) top.set({ ground, front: false });
      };
    }, [ground]),
  );
}
