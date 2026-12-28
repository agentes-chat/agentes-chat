import { afterEach, expect, mock, test } from "bun:test";
import { ApiError, type ArtifactContent, type ArtifactDetail } from "@agenteschat/client";
import { PAGE_CSP } from "@agenteschat/client/lib/isolated-page";
import { given } from "../native";
import { controls, phone, press, pressable, seedState, settle, show, words } from "../render";

/** The files handed to the system's share sheet, and those saved on the phone. */
const sent: string[] = [];
const kept: string[] = [];
afterEach(() => {
  sent.length = 0;
  kept.length = 0;
});
const source = await import("../../src/features/files/source");
mock.module("../../src/features/files/source", () => ({
  ...source,
  shareFile: async (_api: unknown, _orgId: string, file: { title: string }) => sent.push(file.title),
  localCopy: async (_api: unknown, _orgId: string, file: { title: string }) => ({ uri: file.title, source: {} }),
  downloadFile: async ({ uri }: { uri: string }) => kept.push(uri) > 0,
}));
const { DocumentViewer } = await import("../../src/features/files/DocumentViewer");
const { ISOLATED_WEB_VIEW, STORAGE_STANDINS } = await import("../../src/features/blocks/logic");

type Server = Parameters<NonNullable<NonNullable<Parameters<typeof show>[1]>["server"]>>[0];
const BY = { type: "person" as const, id: "u-joao" };
/** An upload as it is kept: its name, its type and its words. */
const upload = (name: string, text: string, contentType = "text/plain", size = text.length) =>
  ({ kind: "file", name, contentType, size, text }) as ArtifactContent;
const made = (content: ArtifactContent, file: Partial<ArtifactDetail> = {}) =>
  ({
    id: "a-file",
    kind: content.kind,
    title: content.kind === "file" ? content.name : "Plan",
    version: 1,
    shownVersion: 1,
    inDrive: true,
    createdBy: BY,
    updatedBy: BY,
    updatedAt: "2026-10-12T13:00:00.000Z",
    audience: { kind: "workspace" },
    content,
    ...file,
  }) as unknown as ArtifactDetail;

/** A file open on its page, or at a message of its conversation. `mayAdd`: whether I may add files here. */
async function open(
  file: ArtifactDetail | (() => ArtifactDetail),
  { mayAdd = true, server, ...at }: { focusId?: string; mayAdd?: boolean; server?: (api: Server) => void } = {},
) {
  const state = seedState();
  const [org] = state.me?.organizations ?? [];
  if (!mayAdd && org) Object.assign(org, { role: "member", permissions: [] });
  await show(<DocumentViewer id="a-file" {...at} />, {
    state,
    server: (api) => {
      api.artifacts.get = async () => (typeof file === "function" ? file() : file);
      server?.(api);
    },
  });
  await settle(12);
}

test("what one must know of a file stands under its name, and who sees a private one leads to its sharing", async () => {
  await open(made(upload("notes.txt", "Milk")));
  expect(words()).toMatch(/^notes\.txt.*João · .*TXT · 4\sbytes.*Milk/);
  await open(made(upload("notes.txt", "Milk"), { audience: { kind: "channel", name: "sales", private: true } }));
  await press(/#sales/);
  expect(phone.opened).toEqual([{ pathname: "/file-share", params: { id: "a-file" } }]);
});

test("an older version says which one it is, not who changed the file since", async () => {
  await open(made(upload("notes.txt", "Milk"), { version: 5, shownVersion: 3 }));
  expect(words()).toContain("Version 3");
  expect(words()).not.toContain("João");
});

test("its copy goes out by the bar's button, its words and the rest by the menu", async () => {
  await open(made(upload("notes.txt", "Milk")));
  await press("Send a copy");
  expect(sent).toEqual(["notes.txt"]);
  await press("More options");
  expect(controls()).toEqual(["Copy text", "Download", "View in Drive", "Share", "Rename", "Move to"]);
  await press("Copy text");
  expect(phone.copied).toEqual(["Milk"]);
});

test("a JSON file reads set out, and as it was written from its menu", async () => {
  await open(made(upload("data.json", '{"a":[1,2]}', "application/json")));
  expect(words()).toContain('"a": [\n    1,');
  await press("More options");
  await press("Raw");
  expect(words()).toContain('{"a":[1,2]}');
  await press("More options");
  await press("Copy text");
  expect(phone.copied).toEqual(['{"a":[1,2]}']);
});

test("Markdown reads as a page, one too long for that as it was written", async () => {
  await open(made(upload("plan.md", "# Launch\n\nIt is **today**.", "text/markdown")));
  expect(words()).toContain("LaunchIt is today.");
  await open(made(upload("plan.md", `# Launch\n${"word ".repeat(60_000)}`, "text/markdown")));
  expect(words()).toContain("# Launch");
});

test("a change of code reads file by file, a diagram as its source", async () => {
  const files = [
    { path: "src/price.ts", patch: "@@ -1 +1 @@\n-const price = 10;\n+const price = 12;" },
    { path: "README.md", patch: "@@ -1 +1 @@\n-Old\n+New" },
  ];
  await open(made({ kind: "diff", files } as ArtifactContent));
  expect(words()).toMatch(/price\.ts.*const price = 12;.*README\.md.*New/s);
  await open(made({ kind: "diagram", mermaid: "graph TD; A-->B" } as ArtifactContent));
  expect(words()).toContain("graph TD; A-->B");
});

test("a page runs apart from the app, whoever wrote it: its policy comes before its own words", async () => {
  const page = "<head><title>Report</title></head><p>Sold out</p>";
  const word = upload("report.docx", "", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  const server = (api: Server) => {
    api.live.officePreview = async () => ({ kind: "document", html: page }) as never;
  };
  for (const file of [
    { kind: "html", html: page } as ArtifactContent,
    upload("report.html", page, "text/html"),
    word,
  ]) {
    await open(made(file), { server });
    const frames = [...document.querySelectorAll("div")].flatMap((el) => {
      const { source, ...how } = given.get(el) ?? {};
      return source ? [{ ...(source as { html: string }), how }] : [];
    });
    expect(frames).toEqual([{ html: expect.stringContaining(page), how: expect.objectContaining(ISOLATED_WEB_VIEW) }]);
    const [{ html } = { html: "" }] = frames;
    const before = html.slice(0, html.indexOf(page));
    expect(before).toContain(PAGE_CSP);
    // One that touches the storage it has none of here keeps drawing.
    expect(before).toContain(STORAGE_STANDINS);
  }
});

test("an Office file is edited as a copy of ours, by whoever may add files here", async () => {
  const word = made(
    upload("report.docx", "", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
  );
  const server = (api: Server) => {
    api.live.officePreview = async () => ({ kind: "document", html: "<p>Sold out</p>" }) as never;
    api.live.openAs = async () => made({ kind: "document" } as ArtifactContent, { id: "a-copy" }) as never;
  };
  await open(word, { server });
  await press("Edit as document");
  await settle();
  expect(phone.opened).toEqual([{ pathname: "/document/[id]", params: { id: "a-copy" } }]);
  await open(word, { server, mayAdd: false });
  expect(pressable("Edit as document")).toBeNull();
});

test("a file the phone doesn't draw goes to another app, one too large to read here is saved", async () => {
  await open(made(upload("photos.zip", "", "application/zip", 9_000)));
  expect(words()).toContain("Send it to another app to open it.");
  await press("Send a copy");
  expect(sent).toEqual(["photos.zip"]);
  await open(made(upload("log.txt", "", "text/plain", 40_000_000)));
  await press("Download");
  expect(kept).toEqual(["log.txt"]);
});

test("a link that didn't say what it leads to goes on to where that opens, at the message it names", async () => {
  await open(made({ kind: "spreadsheet" } as ArtifactContent), { focusId: "m-1" });
  expect(phone.opened).toEqual([{ pathname: "/spreadsheet/[id]", params: { id: "a-file", m: "m-1" } }]);
  const photo = made(upload("shoes.png", "", "image/png"));
  await open(photo);
  expect(phone.opened).toEqual([expect.objectContaining({ pathname: "/images" })]);
  await open(photo, { focusId: "m-2" });
  expect(phone.opened).toEqual([
    { pathname: "/images", params: expect.objectContaining({ m: "m-2", files: expect.stringContaining("a-file") }) },
  ]);
});

test("a file that is gone leads back to the Drive, one that didn't come is tried again", async () => {
  await open(() => {
    throw new ApiError(404, "artifact.not_found", "gone");
  });
  expect(controls()).toContain("Back to the Drive");
  expect(controls()).not.toContain("Try again");
  let answers = false;
  await open(() => {
    if (!answers) throw new ApiError(500, "internal", "down");
    return made(upload("notes.txt", "Milk"));
  });
  answers = true;
  await press("Try again");
  await settle(12);
  expect(words()).toContain("Milk");
});
