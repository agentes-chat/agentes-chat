import { expect, test } from "bun:test";
import { act } from "../../../../packages/ui/node_modules/@testing-library/react";
import { openLive } from "../live";
import { controls, phone, Stacked, show, swipeBack, until, words } from "../render";

const { ImageViewer } = await import("../../src/features/files/ImageViewer");
const { ShowScreen } = await import("../../src/features/live-files/slides/ShowScreen");
const { UsageRecap } = await import("../../src/features/usage/UsageRecap");
const { Text } = await import("../../src/ui/Text");
const { router } = await import("../../src/ui/navigation");

const Page = () => <Text>A page.</Text>;

for (const [what, screen] of [
  ["a picture", <ImageViewer key="p" files="p1" at="0" />],
  ["a presentation", <ShowScreen key="s" id="gone" at={null} follow={null} />],
  ["the usage's story", <UsageRecap key="u" period="last30" />],
] as const)
  test(`over ${what} the clock is light, and a page opened from it has the app's own`, async () => {
    await show(<Stacked first={screen} screens={{ "/page": Page }} />, {});
    expect(phone.clock).toBe("light");
    await act(async () => router.push("/page" as never));
    expect(words()).toContain("A page.");
    expect(phone.clock).toBeNull();
    await swipeBack();
    expect(phone.clock).toBe("light");
  });

test("on a phone a presentation lies down as it opens; a large screen is turned by whoever holds it alone", async () => {
  const opened = async (width: number, height: number) => {
    await openLive("slides", (id) => <ShowScreen id={id} at={null} follow={null} />, { width, height });
    await until(() => expect(controls()).toContain("Notes"));
    return { laid: phone.turns.includes("lying down"), offered: controls().includes("Turn the phone sideways") };
  };
  expect(await opened(390, 844)).toEqual({ laid: true, offered: true });
  expect(await opened(669, 951)).toEqual({ laid: false, offered: false });
});
