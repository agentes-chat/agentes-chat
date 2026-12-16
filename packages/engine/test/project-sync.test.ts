import { expect, test } from "bun:test";
import { compareFields, destination, type ProjectProvider, previewProject } from "../src/project-sync";

const ctx = { orgId: "o", connectionId: "c", provider: "sample", remoteProject: "p", actorId: "a", version: 1 };
const item = { id: "i", fields: { title: "Example" } };
const fake: ProjectProvider = {
  id: "sample",
  capabilities: { destination: false, drafts: false, webhooks: false, comments: false },
  authorize: async () => true,
  items: async () => ({ items: [item, item] }),
};
test("repository-free discovery deduplicates, checks revocation and refuses another provider", async () => {
  expect(destination(fake, [], null, null, "required").kind).toBe("project");
  expect((await previewProject(fake, ctx)).items).toEqual([item]);
  let calls = 0;
  await expect(previewProject({ ...fake, authorize: async () => ++calls === 1 }, ctx)).rejects.toThrow(
    "project.denied",
  );
  await expect(previewProject(fake, { ...ctx, provider: "other" })).rejects.toThrow("project.denied");
});
test("only two-way exports and divergent edits preserve both versions", () => {
  for (const mode of ["once", "inbound", "two-way"] as const) {
    const plan = compareFields(
      mode,
      { title: "both", body: "both", date: "both", x: "off" },
      { title: "a", body: "a", date: null },
      { title: "b", body: "b", date: null, x: "x" },
      { title: "a", body: "c", date: "2026-01-01", x: null },
    );
    expect(plan.outbound).toEqual(mode === "two-way" ? { title: "b" } : {});
    expect(plan.inbound.date).toBe("2026-01-01");
    expect(plan.inbound.x).toBeUndefined();
    expect(plan.conflicts).toEqual(mode === "two-way" ? [{ field: "body", base: "a", local: "b", remote: "c" }] : []);
  }
});
test("destination selection never widens scope", () => {
  const provider = { ...fake, capabilities: { ...fake.capabilities, destination: true, drafts: true } };
  expect(destination(provider, ["a"], null, null, "local")).toEqual({ kind: "selected", id: "a" });
  for (const policy of ["local", "draft", "required"] as const)
    expect(destination(provider, ["a", "b"], null, null, policy).kind).toBe(policy);
  expect(destination(provider, ["a"], "b", null, "local").kind).toBe("denied");
});
