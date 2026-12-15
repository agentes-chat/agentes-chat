import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The launcher draws a Home Screen widget from RemoteViews, which inflates only the classes Android marks as remote
 * views: any other one (a plain View, a Space, a view of our own) fails the whole card with "Problem loading widget",
 * and no build or type check sees it. A sweep over every layout of the module, every element.
 */
const LAYOUTS = join(import.meta.dir, "..", "modules", "home-widgets", "android", "src", "main", "res", "layout");

/** What RemoteViews inflates on every Android the app runs on: CheckBox, RadioButton, RadioGroup and Switch wait for 12. */
const REMOTE = new Set([
  "AdapterViewFlipper",
  "AnalogClock",
  "Button",
  "Chronometer",
  "FrameLayout",
  "GridLayout",
  "GridView",
  "ImageButton",
  "ImageView",
  "LinearLayout",
  "ListView",
  "ProgressBar",
  "RelativeLayout",
  "StackView",
  "TextView",
  "ViewFlipper",
  "ViewStub",
  "include",
]);

test("a Home Screen widget's layouts hold only what RemoteViews inflates", () => {
  const layouts = readdirSync(LAYOUTS).filter((f) => f.endsWith(".xml"));
  expect(layouts.length).toBeGreaterThan(0);
  const offenders = layouts.flatMap((file) =>
    [...readFileSync(join(LAYOUTS, file), "utf8").matchAll(/<([A-Za-z][\w.]*)[\s/>]/g)]
      .map((m) => m[1] ?? "")
      .filter((tag) => !REMOTE.has(tag))
      .map((tag) => `${file}: <${tag}>`),
  );
  expect(offenders).toEqual([]);
});
