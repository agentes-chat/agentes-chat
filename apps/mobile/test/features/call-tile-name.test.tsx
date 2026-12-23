import { expect, spyOn, test } from "bun:test";
import { NAME_WAIT_MS } from "@agenteschat/client/lib/call-card";
import { NO_MARKS } from "@agenteschat/client/lib/call-room";
import { t } from "i18next";
import { act } from "react";
import { on, show } from "../render";

const { tilesOf } = await import("../../src/features/calls/logic");
const { CallTile } = await import("../../src/features/calls/parts");

test("someone the workspace's lists don't have yet: no word for them until 8 s have gone by", async () => {
  const [tile] = tilesOf(
    undefined,
    [{ identity: "u:u-new", speaking: false, mic: true, camera: false, attributes: {}, marks: NO_MARKS } as never],
    "u-walter",
  ).filter((x) => x.id === "u-new");
  if (!tile) throw new Error("no tile");
  const waits: (() => void)[] = [];
  const real = globalThis.setTimeout;
  const clock = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) =>
    ms === NAME_WAIT_MS ? waits.push(run) : real(run, ms)) as never);
  try {
    await show(
      <CallTile
        t={t}
        tile={tile}
        width={160}
        face={undefined}
        viewer="u:u-walter"
        still
        onCapped={() => {}}
        onWatch={() => {}}
      />,
    );
    expect(waits.length).toBeGreaterThan(0);
    expect(on().queryByText("Person")).toBeNull();
    expect(document.body.innerHTML).not.toContain("Person");
    await act(async () => {
      for (const run of waits) run();
    });
    expect(on().getByText("Person")).toBeTruthy();
  } finally {
    clock.mockRestore();
  }
});
