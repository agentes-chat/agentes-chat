import { useIsPreview } from "expo-router";
import { useEffect } from "react";
import { peekShown } from "./home-push";

/** On a screen a row of Conversas can be peeked at with: once its preview closes, nothing of it stays behind the list. */
export function usePeek(): boolean {
  const peeking = useIsPreview();
  useEffect(() => (peeking ? peekShown() : undefined), [peeking]);
  return peeking;
}
