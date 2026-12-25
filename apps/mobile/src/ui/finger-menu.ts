import { requireOptionalNativeModule } from "expo";
import { TOUCH } from "./rhythm";

/** A place in the window, in its points. */
export interface Place {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The app's own module (`modules/finger-menu`). */
interface FingerMenuModule {
  /** Whether this system can open a menu at a place the app chooses. */
  available: boolean;
  /** Where a view stands, in a sheet too. */
  place(tag: number): Promise<Place | null>;
  /** iOS: the system's menu from that place, answered with the pick's id, or null. Rejects when it showed none. */
  show(ask: Place & { choice: boolean; entries: MenuEntry[] }): Promise<string | null>;
  /** iOS: the menu up goes, with no pick. */
  close(): Promise<void>;
}

interface MenuEntry {
  id: string;
  title: string;
  subtitle?: string | undefined;
  symbol?: string | undefined;
  image?: string | undefined;
  on?: boolean | undefined;
  destructive?: boolean | undefined;
  disabled?: boolean | undefined;
  section?: string | undefined;
}

const native = requireOptionalNativeModule<FingerMenuModule>("FingerMenu");

/** The menu at the finger, where the system has one; null, and every choice opens in the app's sheet. */
export const fingerMenu = native?.available ? native : null;

/** What a finger pressed: the part, the finger's own point, and whether it is still down, holding. */
export interface Pressed {
  part: Place;
  finger: { x: number; y: number };
  held: boolean;
}

/** Wider than this, a part is a row, whose menu hangs from the value at its end. */
const ROW_WIDTH = 200;
const ROW_END = 120;
/** Taller than this, a part is no control (a picture, a card): its menu grows from the finger. */
const CONTROL_HEIGHT = 96;

/** What a menu grows from: the control pressed, the end of a row, or the finger itself where it holds something. */
export function menuPlace({ part, finger, held }: Pressed): Place {
  if (held || part.height > CONTROL_HEIGHT)
    return { x: finger.x - TOUCH / 2, y: finger.y - TOUCH / 2, width: TOUCH, height: TOUCH };
  if (part.width > ROW_WIDTH)
    return { x: part.x + part.width - ROW_END, y: part.y, width: ROW_END, height: part.height };
  return part;
}
