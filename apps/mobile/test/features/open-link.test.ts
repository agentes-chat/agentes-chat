import { describe, expect, test } from "bun:test";
import { type LinkWays, openLinkIn } from "../../src/features/links/logic";

const SERVER = "https://agentes.example.com";

function ways(appTakes: boolean | "fails" | null) {
  const went: string[] = [];
  const w: LinkWays = {
    inApp:
      appTakes === null
        ? null
        : async (href) => {
            went.push(`app ${href}`);
            if (appTakes === "fails") throw new Error("no module");
            return appTakes;
          },
    sheet: async (href) => went.push(`sheet ${href}`),
    system: async (href) => went.push(`system ${href}`),
  };
  return { w, went };
}

describe("a link of another site", () => {
  const pr = "https://github.com/agentes-chat/agentes-chat/pull/2200";

  test("opens in the app installed for it, and nowhere else", async () => {
    const { w, went } = ways(true);
    await openLinkIn(pr, SERVER, w);
    expect(went).toEqual([`app ${pr}`]);
  });

  test("opens in the in-app sheet when no app claims it, or the build has no module", async () => {
    for (const appTakes of [false, "fails", null] as const) {
      const { w, went } = ways(appTakes);
      await openLinkIn(pr, SERVER, w);
      expect(went.at(-1)).toBe(`sheet ${pr}`);
    }
  });

  test("a page of this server never goes to an app, so ours can't take it back in a loop", async () => {
    const { w, went } = ways(true);
    await openLinkIn(`${SERVER}/pricing`, SERVER, w);
    expect(went).toEqual([`sheet ${SERVER}/pricing`]);
  });

  test("the system's browser when the sheet can't open", async () => {
    const { w, went } = ways(false);
    w.sheet = async () => {
      throw new Error("no sheet");
    };
    await openLinkIn(pr, SERVER, w);
    expect(went).toEqual([`app ${pr}`, `system ${pr}`]);
  });
});
