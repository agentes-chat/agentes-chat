import { expect, test } from "bun:test";
import type { ArtifactDetail } from "@agenteschat/client";
import { ATLAS_ID, on, seedState, show, words } from "../render";

const { DeckPage } = await import("../../src/features/live-files/office/OfficePages");
const { PresentFaces } = await import("../../src/features/live-files/shared/HereFaces");

test("who is in a file now is read out by name: nothing beside the faces says it", async () => {
  const state = seedState();
  const me = state.me?.user;
  await show(
    <PresentFaces
      ring="#fff"
      present={[
        { kind: "person", id: me?.id ?? "", mode: "viewing" },
        { kind: "agent", id: ATLAS_ID, mode: "editing" },
      ]}
    />,
    { state },
  );
  const faces = on().getByRole("img", { name: `In it now: ${me?.name} and Atlas` });
  expect(faces.closest("[data-unread]")).toBeNull();
});

test("an uploaded deck's slides are read out: their words are all the screen has", async () => {
  const text = { type: "text", x: 0, y: 0, w: 400, h: 100, text: [{ runs: [{ text: "Sales grew" }] }] };
  const deck = { theme: "paper", media: {}, slides: [{ elements: [text] }] };
  const detail = { id: "f1", kind: "file", title: "Plan.pptx", content: { kind: "file", name: "Plan.pptx" } };
  await show(<DeckPage detail={detail as unknown as ArtifactDetail} />, {
    server: (api) => {
      api.live = { ...api.live, officePreview: async () => ({ kind: "deck", deck }) } as unknown as typeof api.live;
    },
  });
  expect(words()).toContain("Sales grew");
  expect(on().getByText("Sales grew").closest('[aria-hidden="true"]')).toBeNull();
});
