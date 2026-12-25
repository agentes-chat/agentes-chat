import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { zip } from "../src";
import { isReadFile, readFileHtml } from "../src/live/read-file";
import { PNG, tar, tarEntry } from "./file-fixtures";

const bytesOf = (s: string) => new TextEncoder().encode(s);
const read = (name: string, bytes: Uint8Array) =>
  readFileHtml({ name, contentType: "application/octet-stream", bytes });

describe("files read out as a page", () => {
  test("which files: by name or by type, never one the apps draw themselves", () => {
    expect(isReadFile("Old.DOC")).toBe(true);
    expect(isReadFile("letter", "application/rtf; charset=binary")).toBe(true);
    expect(isReadFile("costs.xlsx")).toBe(false);
    expect(isReadFile("notes.txt", "text/plain")).toBe(false);
    expect(isReadFile("x.constructor")).toBe(false);
  });

  test("a document's words, its headings as headings and its markup as text", async () => {
    const odt = zip([
      ["mimetype", "application/vnd.oasis.opendocument.text"],
      [
        "content.xml",
        `<office:document-content xmlns:office="o" xmlns:text="t"><text:h text:outline-level="2">Plan &amp; goals</text:h><text:p>&lt;script&gt;alert(1)&lt;/script&gt;</text:p></office:document-content>`,
      ],
    ]);
    const html = await read("plan.odt", odt);
    expect(html).toContain("<h2>Plan &amp; goals</h2>");
    expect(html).toContain("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>");
    expect(html).not.toContain("<script");
    expect(await read("letter.rtf", bytesOf("{\\rtf1\\ansi Dear Ana,\\par See you soon.}"))).toContain(
      "<p>Dear Ana,\nSee you soon.</p>",
    );
  });

  test("a slide's number stands alone, with none of the words an AI is told", async () => {
    const odp = zip([
      ["mimetype", "application/vnd.oasis.opendocument.presentation"],
      [
        "content.xml",
        `<o:d xmlns:o="o" xmlns:draw="d" xmlns:text="t"><draw:page><text:p>Hello</text:p></draw:page></o:d>`,
      ],
    ]);
    const html = await read("deck.odp", odp);
    expect(html).toContain("<h2>1</h2>\n<p>Hello</p>");
    expect(html).not.toContain("Slide");
  });

  test("an email: subject, people, date, words and what is attached", async () => {
    const eml = [
      "From: Ana <ana@example.com>",
      "To: Bo <bo@example.com>",
      "Subject: Prices <new>",
      "Date: Fri, 25 Dec 2026 14:03:00 +0000",
      'Content-Type: multipart/mixed; boundary="b"',
      "",
      "--b",
      "Content-Type: text/plain",
      "",
      "See the list.",
      "--b",
      'Content-Disposition: attachment; filename="list.csv"',
      "Content-Type: text/csv",
      "",
      "a,b",
      "--b--",
      "",
    ].join("\r\n");
    const html = await read("prices.eml", bytesOf(eml));
    expect(html).toContain("<h1>Prices &lt;new&gt;</h1>");
    expect(html).toContain("Ana &lt;ana@example.com&gt; → Bo &lt;bo@example.com&gt;\n2026-12-25 14:03 UTC");
    expect(html).toContain("See the list.");
    expect(html).toContain("<span>list.csv</span>");
  });

  test("an archive's files by name and size, escaped, through a gzip too", async () => {
    const html = await read("files.zip", zip([["docs/<b>.txt", "hello"]]));
    expect(html).toContain("<li><span>docs/&lt;b&gt;.txt</span><span>5 bytes</span></li>");
    const packed = new Uint8Array(gzipSync(tar(tarEntry("a.txt", "one"))));
    expect(await read("backup.tgz", packed)).toContain("<span>a.txt</span>");
    expect(await read("server.log.gz", new Uint8Array(gzipSync("# started\nready")))).toContain(
      "<pre># started\nready</pre>",
    );
    // A gzip in a gzip is named, never opened again.
    const twice = new Uint8Array(gzipSync(gzipSync("deep")));
    expect(await read("twice.gz.gz", twice)).toContain("<span>twice.gz</span>");
  });

  test("a design file shows the picture it carries; one with none, its files", async () => {
    const sketch = zip([
      ["document.json", "{}"],
      ["previews/preview.png", PNG],
    ]);
    expect(await read("home.sketch", sketch)).toContain('src="data:image/png;base64,');
    // What only calls itself a picture never goes in the page.
    const forged = await read("home.sketch", zip([["previews/preview.png", "<svg onload=alert(1)>"]]));
    expect(forged).not.toContain("<img");
    expect(forged).toContain("<span>previews/preview.png</span>");
    // A plain zip lists its files even with such a name among them.
    expect(await read("site.zip", zip([["preview.png", PNG]]))).toContain("<span>preview.png</span>");
  });

  test("a file that is none of what its name says is unreadable", async () => {
    await expect(read("old.doc", new Uint8Array([0, 1, 2, 3]))).rejects.toMatchObject({ code: "office.unreadable" });
  });
});
