import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { applyEdits, edit, restoreEdits } from "../src/lib/optimistic";

test("a change the server refused leaves the list as it stood: what it held, its age and its failed read", async () => {
  const qc = new QueryClient();
  const queryKey = ["requests"];
  const offline = new Error("offline");
  qc.setQueryData(queryKey, ["a", "b"], { updatedAt: 1_000 });
  await qc.prefetchQuery({ queryKey, queryFn: () => Promise.reject(offline), retry: false });
  await qc.invalidateQueries({ queryKey, refetchType: "none" });
  const before = applyEdits(qc, [edit<string[]>(queryKey, (list) => list.filter((id) => id !== "a"))]);
  expect(qc.getQueryData<string[]>(queryKey)).toEqual(["b"]);
  restoreEdits(qc, before);
  expect(qc.getQueryState(queryKey)).toMatchObject({
    data: ["a", "b"],
    dataUpdatedAt: 1_000,
    isInvalidated: true,
    status: "error",
    error: offline,
  });
});
