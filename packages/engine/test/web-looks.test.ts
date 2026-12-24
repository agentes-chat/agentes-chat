import { expect, test } from "bun:test";
import { ownLook, searchLook } from "../src/web-looks";

test("a brain's own search says the sites its answer links, a page its site without the query string", () => {
  const search = { name: "WebSearch", input: { query: "bairros de Lisboa" } };
  expect(ownLook(search, false)).toEqual({ query: "bairros de Lisboa", state: "open" });
  const content =
    'Links: [{"title":"A","url":"https://guia.example.com/a"},{"title":"B","url":"https://guia.example.com/b"},{"title":"C","url":"https://www.blog.example/c"}]';
  expect(ownLook({ ...search, result: { content } }, true)).toEqual({
    query: "bairros de Lisboa",
    state: "done",
    found: ["guia.example.com", "www.blog.example"],
  });
  const page = { name: "WebFetch", input: { url: "https://user:pw@guia.example.com/a/?token=abc" } };
  expect(ownLook({ ...page, result: { content: "", isError: true } }, true)).toEqual({
    site: "guia.example.com/a",
    state: "failed",
  });
  expect(ownLook({ name: "Bash", input: { command: "curl https://guia.example.com" } }, true)).toBeNull();
});

test("a search never shows a credential it carries", () => {
  expect(JSON.stringify(searchLook(`why sk-${"a1B2".repeat(8)} fails`, "open"))).not.toContain("a1B2");
});
