import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

describe("the search tab", () => {
  test("a search that failed says so with a retry, never as nothing found", () => {
    const results = src("features/search/SearchResults.tsx");
    expect(results).toContain("const failed = words && hits.isError && !hits.data;");
    expect(results).toContain("{failed ? <LoadFailed onRetry={() => void hits.refetch()} /> : null}");
    expect(results).toContain("{words && !failed && isEmpty(r) && settingItems.length === 0 && !hits.isFetching ? (");
  });
});
