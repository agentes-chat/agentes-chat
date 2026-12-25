import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup, within } from "@testing-library/react";
import { objectUrls } from "@/lib/object-urls";
import type { DrawablePicture } from "@/lib/picture-file";
import { createFakeApi, fakeLiveOf, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

const real = { ...objectUrls };
let urls = 0;
const picture = (width = 600, height = 800) => ({ blob: new Blob(["a"]), width, height });
let pictures: () => Promise<DrawablePicture[]> = async () => [];
let left = 0;
mock.module("@/lib/picture-file", () => ({
  drawablePictures: async (_file: Blob, _name: string, signal: AbortSignal) => {
    closed = signal;
    return { pictures: await pictures(), left };
  },
}));
let closed: AbortSignal | undefined;
beforeAll(() => {
  objectUrls.create = () => `blob:made-${++urls}`;
  objectUrls.revoke = () => {};
});
afterAll(() => {
  Object.assign(objectUrls, real);
});
afterEach(cleanup);

/** The start of a plot of 640 × 480. */
const PLOT = btoa("\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\x02\x80\0\0\x01\xe0\x08\x06\0\0\0");

/** The file in the viewer, sent as a browser that knows no type for it. */
async function opened(name: string, body: BlobPart, type = "", prepare?: (id: string, api: Api) => void) {
  const api = createFakeApi(seedState());
  const file = await api.artifacts.upload(ORG_ID, new File([body], name, { type }));
  prepare?.(file.id, api);
  await renderApp(`/org/${ORG_ID}/drive?artifact=${file.id}`, { api });
  await settle(12);
  return screen().getByRole("dialog", { name });
}
type Api = ReturnType<typeof createFakeApi>;

test("an archive shows what the server read of it, with nothing offered to edit", async () => {
  const dialog = await opened("site.zip", "PK", "application/zip", (id, api) =>
    fakeLiveOf.get(api)?.previews.set(id, { kind: "document", html: "<ul><li>index.html</li></ul>" }),
  );
  expect(dialog.querySelector("iframe.lf-office__doc")).not.toBeNull();
  expect(dialog.querySelector(".lf-office__bar")).toBeNull();
  expect(within(dialog).queryByRole("button", { name: /Editar como/ })).toBeNull();
});

test("a text of any name and size up to the limit is read; past it the card says it is too large", async () => {
  const long = `${"linha\n".repeat(50_000)}fim`;
  let dialog = await opened("servidor.log", long, "text/plain");
  expect(dialog.querySelector(".file-view__text")?.textContent?.endsWith("fim")).toBe(true);
  cleanup();
  dialog = await opened("Makefile", "all:\n\techo oi");
  expect(dialog.querySelector(".file-view__text")?.textContent).toBe("all:\n\techo oi");
  cleanup();
  const tooLarge = "Arquivo grande demais para a prévia. Baixe para abrir.";
  dialog = await opened("tudo.log", "x".repeat(2 * 1024 * 1024 + 1), "text/plain");
  expect(dialog.querySelector(".file-none__why")?.textContent).toBe(tooLarge);
  cleanup();
  // A document past what the server reads is too large too, not a type with no preview.
  dialog = await opened("livro.epub", new Uint8Array(25 * 1024 * 1024 + 1));
  expect(dialog.querySelector(".file-none__why")?.textContent).toBe(tooLarge);
});

test("a notebook draws its cells, what they printed and its plots", async () => {
  const book = {
    cells: [
      { cell_type: "markdown", source: "Vendas **do mês**" },
      {
        cell_type: "code",
        source: "print(1)",
        outputs: [{ text: "1\n" }, { data: { "image/png": PLOT } }],
      },
    ],
  };
  const dialog = await opened("vendas.ipynb", JSON.stringify(book));
  expect(dialog.querySelector(".file-view__cells strong")?.textContent).toBe("do mês");
  expect(dialog.querySelector(".code-card__code")?.textContent).toBe("print(1)");
  expect(dialog.querySelector(".file-view__text")?.textContent).toBe("1");
  expect(dialog.querySelector(".file-view__cells > img")?.getAttribute("src")).toBe(`data:image/png;base64,${PLOT}`);
});

test("a notebook with too much code to color is plain text, its plots still drawn", async () => {
  const book = {
    cells: [{ cell_type: "code", source: "x = 1\n".repeat(40_000), outputs: [{ data: { "image/png": PLOT } }] }],
  };
  const dialog = await opened("vendas.ipynb", JSON.stringify(book));
  expect(dialog.querySelector(".code-card")).toBeNull();
  expect(dialog.querySelector(".file-view__cells > .file-view__text")?.textContent?.length).toBe(240_000);
  expect(dialog.querySelector(".file-view__cells > img")).not.toBeNull();
});

test("a contact file reads as its people", async () => {
  const dialog = await opened("bia.vcf", "BEGIN:VCARD\nFN:Bia\nEMAIL:bia@example.com\nEND:VCARD", "text/vcard");
  expect(dialog.querySelector(".file-view__card")?.textContent).toBe("Biabia@example.com");
});

test("a picture the browser may not draw is converted: one on the stage, a scan's pages in a column", async () => {
  pictures = async () => [picture()];
  let dialog = await opened("IMG_1.HEIC", "heic");
  expect(dialog.querySelector(".file-view--image img")?.getAttribute("src")).toStartWith("blob:made-");
  cleanup();
  pictures = async () => [picture(), picture()];
  dialog = await opened("contrato.tiff", "tiff", "image/tiff");
  const pages = [...dialog.querySelectorAll(".file-view__pages > img")];
  expect(pages.map((p) => [p.getAttribute("width"), p.getAttribute("height")])).toEqual([
    ["600", "800"],
    ["600", "800"],
  ]);
  expect(dialog.querySelector(".file-view__pages > p")).toBeNull();
  expect(closed?.aborted).toBe(false);
  cleanup();
  expect(closed?.aborted).toBe(true);
  left = 3;
  dialog = await opened("contrato.tiff", "tiff", "image/tiff");
  expect(dialog.querySelector(".file-view__pages > p")?.textContent).toStartWith("+3 · ");
  expect(dialog.querySelector(".file-view__pages > img")?.getAttribute("alt")).toEndWith("(1/5)");
  left = 0;
  cleanup();
  pictures = async () => {
    throw new Error("broken");
  };
  dialog = await opened("foto.psd", "psd");
  expect(dialog.querySelector(".file-none__why")?.textContent).toBe(
    "Não deu para mostrar a prévia. Baixe o arquivo para abrir.",
  );
});

test("an Illustrator file opens as the PDF it is; one kept without it shows its card", async () => {
  let dialog = await opened("logo.ai", "%PDF-1.6", "application/postscript");
  expect(dialog.querySelector("iframe.file-view__pdf")).not.toBeNull();
  cleanup();
  dialog = await opened("logo.ai", "%!PS-Adobe-3.0", "application/postscript");
  expect(dialog.querySelector("iframe")).toBeNull();
  expect(dialog.querySelector(".file-none__why")?.textContent).toBe(
    "Não deu para mostrar a prévia. Baixe o arquivo para abrir.",
  );
});
