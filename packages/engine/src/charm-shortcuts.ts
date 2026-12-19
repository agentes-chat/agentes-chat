/**
 * The Charm's shortcuts (ADR 0320): a few things to jot down in one press (an expense, the shopping list, a set at the
 * gym, a note), first in its launcher. Each is a Charm app (`charm-apps.ts`): what is said in one reaches its agent
 * with the shortcut's name in `meta.via.app`, and the agent reads what it is for. This round the list is fixed here.
 */
import { charmAppOf } from "./charm-apps";

/** The drawings the firmware has for a shortcut; an unknown one is drawn as `mic` there. */
export const CHARM_SHORTCUT_ICONS = ["coin", "cart", "dumbbell", "pencil", "book", "pot", "star", "mic"] as const;
export type CharmShortcutIcon = (typeof CHARM_SHORTCUT_ICONS)[number];

/** At most this many go to a Charm: the firmware keeps no more. */
export const CHARM_SHORTCUTS_MAX = 6;

export interface CharmShortcut {
  /** Its Charm app name (`charmAppOf`): the `app` of the speech said in it. */
  id: string;
  /** What the launcher shows under its icon, in the Charm's language. */
  name: string;
  icon: CharmShortcutIcon;
  /** One of the agents' colors (`AGENT_LOOK.colors`), which the firmware knows; an unknown one is its default there. */
  color: string;
  /** Who hears what is said in it; absent: the person's right hand. */
  agentId?: string;
}

export const CHARM_SHORTCUTS: readonly CharmShortcut[] = [
  { id: "gastos", name: "Gastos", icon: "coin", color: "green" },
  { id: "lista", name: "Lista", icon: "cart", color: "amber" },
  { id: "treino", name: "Treino", icon: "dumbbell", color: "rose" },
  { id: "nota", name: "Anotar", icon: "pencil", color: "indigo" },
];

/** The shortcut speech was said in (`talk.start`'s `app`), or null for any other app or none. */
export function charmShortcutOf(app: unknown): CharmShortcut | null {
  const id = charmAppOf(app);
  return id ? (CHARM_SHORTCUTS.find((s) => s.id === id) ?? null) : null;
}

/** What `ready` carries of the shortcuts: no more than the firmware keeps. */
export function charmShortcutsFrame(): CharmShortcut[] {
  return CHARM_SHORTCUTS.slice(0, CHARM_SHORTCUTS_MAX).map((s) => ({ ...s }));
}
