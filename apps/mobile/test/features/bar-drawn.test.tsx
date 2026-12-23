import { beforeEach, expect, test } from "bun:test";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { animate, motion as preference } from "../native";
import { press, show } from "../render";

const { barParts } = await import("../../src/features/tabs/bar");
const { BottomBar } = await import("../../src/features/tabs/BottomBar");
const { createBarControl } = await import("../../src/features/tabs/control");
const { useBarMotion } = await import("../../src/features/tabs/use-bar-motion");
const { router } = await import("../../src/ui/navigation");
const { noteWorkspaceOnScreen } = await import("../../src/features/links/on-screen");
const { redirectSystemPath } = await import("../../app/+native-intent");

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
    for (const y of [40, 200]) {
      motion.foot.list.set({ y, end: LONG });
      animate();
    }
  });
  expect(motion.fold.get()).toBe(1);
  await act(async () => control.close());
  expect({ fold: motion.fold.get(), folded: control.get().folded }).toEqual({ fold: 0, folded: false });
});

test("a link to the place under the search shows that place; a screen opened from the search leaves it to come back to", async () => {
  const { control } = await overChats();
  await act(async () => control.open());
  await act(async () => router.push("/chat/geral"));
  expect(control.get().searching).toBe(true);
  await act(async () => router.navigate("/"));
  expect(control.get().searching).toBe(false);
});

test("so does a link from outside the app", async () => {
  const { control } = await overChats();
  noteWorkspaceOnScreen("org-1");
  const follow = async (path: string) => {
    await act(async () => control.open());
    await act(async () => {
      redirectSystemPath({ path, initial: false });
    });
    return control.get().searching;
  };
  try {
    expect(await follow("https://app.agentes.chat/org/org-1/home")).toBe(false);
    expect(await follow("agenteschat://activity")).toBe(false);
    expect(await follow("https://app.agentes.chat/org/org-1/c/geral")).toBe(true);
  } finally {
    noteWorkspaceOnScreen(null);
  }
});

test("two quick taps on a place take the one being left nowhere, and one drawn on the way is never in front", async () => {
  const { control } = await overChats();
  let tops = 0;
  control.onTop(() => {
    tops++;
  });
  await press("Drive");
  await press("Drive");
  expect(tops).toBe(0);
  await press("Agents");
  await act(async () => control.arrive("drive"));
  expect(control.get().tab).toBe("chats");
  await act(async () => control.arrive("agents"));
  expect(control.get().tab).toBe("agents");
  await press("Agents");
  expect(tops).toBe(1);
});
