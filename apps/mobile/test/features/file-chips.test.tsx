import { expect, test } from "bun:test";
import type { ArtifactDetail, LiveKind } from "@agenteschat/client";
import { caughtUp, openLive } from "../live";
import { ADA_ID, controls, ORG_ID, on, phone, press, seedState, settle, words } from "../render";

const { useArtifact } = await import("@agenteschat/client");
const { FileChips } = await import("../../src/features/live-files/shared/FileChips");
const { useLiveDoc } = await import("../../src/features/live-files/shared/useLiveDoc");
const { PageChips } = await import("../../src/ui");

const ADA = { kind: "agent", id: ADA_ID } as const;
const RITA = { kind: "person", id: "u-rita" } as const;
const JOAO = { kind: "person", id: "u-joao" } as const;

/** What stands under the title of a file João changed at noon, an hour ago. */
const open = (kind: LiveKind = "document", more: Partial<Parameters<typeof openLive>[2]> = {}) => {
  function Under({ id }: { id: string }) {
    const live = useLiveDoc(id, { kind });
    const file = useArtifact(ORG_ID, id).data as ArtifactDetail | undefined;
    const from = { name: "Menu.docx", said: "Imported from Menu.docx by João" };
    return (
      <PageChips>
        <FileChips live={live} kind={kind} detail={file} from={kind === "document" ? from : undefined} />
      </PageChips>
    );
  }
  return openLive(kind, (id) => <Under id={id} />, more);
};

test("under a file's title: who changes it now and who else has it open, both leading to who is here", async () => {
  const state = seedState();
  const joao = state.members.find((m) => m.userId === JOAO.id);
  if (joao) state.members.push({ ...joao, userId: RITA.id, name: "Rita", email: "rita@example.com" });
  const { id, here } = await open("document", { state });
  expect(words()).toContain("João");
  await here(ADA, { mode: "editing" });
  // While someone changes it, who did last is old news.
  expect(words()).not.toContain("João");
  await here(RITA, { mode: "viewing" });
  expect(controls()).toEqual(["Ada is writing", "Rita is here"]);
  await press("Ada is writing");
  await settle();
  expect(phone.opened).toEqual([{ pathname: "/here/[id]", params: { id } }] as never);
  await here(JOAO, { mode: "editing" });
  expect(controls()).toEqual(["Ada and João are writing", "Rita is here"]);
  for (const who of [ADA, RITA, JOAO]) await here(who, null);
  expect(controls()).toEqual([]);
  expect(words()).toContain("João");
});

test("what I must know of a file comes first: that I may only read it, or that there is no connection once it lasts", async () => {
  const { server, id } = await open("spreadsheet", { mode: "view" });
  expect(words()).toMatch(/^Read-only.*João/);
  server.setMode(id, "edit");
  await caughtUp();
  expect(words()).not.toContain("Read-only");
  server.offline = true;
  server.closeSockets();
  await caughtUp();
  expect(words()).not.toContain("No connection");
  await caughtUp(1300);
  expect(words()).toMatch(/^No connection/);
});

test("a file made from an Office one says its name, and how it came whole to who hears it", async () => {
  await open();
  expect(on().getByLabelText("Imported from Menu.docx by João").textContent).toBe("Menu.docx");
});
