import type { ApiClient, ArtifactContent } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, waitFor, within } from "storybook/test";
import { frameSource } from "@/components/PageFrame";
import { ADA_ID, ENG_ID, ORG_ID, screen } from "../app";
import { said } from "../chat/said";
import { pageDrawn } from "../page-frame";

/** Pages agents write, running in the sealed frame: an HTML page in the viewer, a live block in the conversation. */
const meta = {
  title: "Web/Files/Written Pages",
  parameters: {
    covers: {
      route: "/org/$orgId/drive",
      files: ["components/PageFrame.tsx", "components/artifacts/HtmlFrame.tsx", "components/live/media/PageStage.tsx"],
    },
  },
} satisfies Meta;
export default meta;

const PAGE: ArtifactContent = {
  kind: "html",
  html: '<!doctype html><html><body style="margin:0;font-family:sans-serif;padding:24px"><h1 id="t">Errors</h1><p id="p"></p><script>document.getElementById("p").textContent = [142, "events,", 3, "open issues"].join(" ")</script></body></html>',
};
const BLOCK: ArtifactContent = {
  kind: "block",
  subtitle: "Drag to see the effect",
  html: '<h3>Budget</h3><label>Search ads <input type="range" min="0" max="100" value="40" oninput="o.textContent = this.value"></label><p>Moved: <output id="o">40</output> thousand</p>',
};
const told = () =>
  waitFor(
    () => {
      if (!document.querySelector(".error-state")) throw new Error("nothing says it didn't come yet");
    },
    { timeout: 5000 },
  );

/** A file opened in the viewer, or posted by Ada in #eng. */
function shown(content: ArtifactContent, title: string, where: "drive" | "chat", play: StoryObj["play"]): StoryObj {
  const id = "00000000-0000-4000-8000-00000000f11e";
  const meta = { artifacts: [{ id, version: 1 }] };
  return screen(where === "drive" ? `/org/${ORG_ID}/drive?artifact=${id}` : `/org/${ORG_ID}/c/${ENG_ID}`, {
    state: (s) => {
      if (where === "chat") s.messages.push(said("page", { type: "agent", id: ADA_ID }, "Here it is.", 2, { meta }));
      return s;
    },
    prepare: async (api: ApiClient) => {
      const made = await api.artifacts.create(ORG_ID, { title, content, channelId: ENG_ID });
      const { get } = api.artifacts;
      api.artifacts.get = async (org, asked, ...rest) =>
        asked === id ? { ...(await get(org, made.id, ...rest)), id } : get(org, asked, ...rest);
    },
    play,
  });
}
/** No document comes: a server that has none. */
const withoutFrame: StoryObj["beforeEach"] = () => {
  const { src } = frameSource;
  frameSource.src = URL.createObjectURL(new Blob(["<!doctype html><title>Not found</title>"], { type: "text/html" }));
  return () => {
    frameSource.src = src;
  };
};
const page = () => within(document.body);
const run = async () => userEvent.click(await page().findByRole("button", { name: "Open block" }, { timeout: 5000 }));

export const Page = shown(PAGE, "This week's errors", "drive", async () => pageDrawn("iframe.artifact-html"));
export const Block = shown(BLOCK, "Budget", "chat", async () => {
  await run();
  await pageDrawn("iframe.live-block__frame");
});
export const PageWithoutItsFrame = {
  ...shown(PAGE, "This week's errors", "drive", async () => told()),
  beforeEach: withoutFrame,
  tags: ["narrow"],
};
export const BlockWithoutItsFrame = {
  ...shown(BLOCK, "Budget", "chat", async () => {
    await run();
    await told();
  }),
  beforeEach: withoutFrame,
  tags: ["narrow"],
};
