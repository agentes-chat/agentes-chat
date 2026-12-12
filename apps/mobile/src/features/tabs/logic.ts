import type { HeaderAction } from "@/ui/headerActions";

/** A tab's main action belongs in the bar, clear of previews, badges and file controls even at large text sizes. */
export function tabCreateAction(action: Pick<HeaderAction, "label" | "onPress" | "disabled" | "menu">): HeaderAction {
  return { icon: "plus", sf: "plus", prominent: true, ...action };
}
