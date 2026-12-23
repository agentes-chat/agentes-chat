import { beforeEach, expect, test } from "bun:test";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { motion as preference } from "../native";
import { show } from "../render";

const { barParts } = await import("../../src/features/tabs/bar");
const { BottomBar } = await import("../../src/features/tabs/BottomBar");
const { createBarControl } = await import("../../src/features/tabs/control");
const { useBarMotion } = await import("../../src/features/tabs/use-bar-motion");

const PARTS = barParts("ios", 34);
/** A list with plenty to read, from its top. */
const LONG = 3000;

beforeEach(() => {
  preference.less = false;
});

/** The bar over Conversas, as the tabs hold it. */
async function overChats() {
  const control = createBarControl();
  control.arrive("chats");
  const held: { motion?: ReturnType<typeof useBarMotion> } = {};
  function Foot() {
    held.motion = useBarMotion(control, PARTS, false);
    return (
      <BottomBar
        control={control}
        motion={held.motion}
        parts={PARTS}
        glass={false}
        chats={0}
        waiting={0}
        onCall={false}
      />
    );
  }
  await show(<Foot />);
  return { control, motion: held.motion as ReturnType<typeof useBarMotion> };
}

test("another workspace gives the four places back, wherever the list before it was read down to", async () => {
  const { control, motion } = await overChats();
  await act(async () => {
    motion.foot.follow(40, LONG);
    motion.foot.follow(200, LONG);
  });
  expect(motion.fold.get()).toBe(1);
  await act(async () => control.close());
  expect({ fold: motion.fold.get(), folded: control.get().folded }).toEqual({ fold: 0, folded: false });
});
