/**
 * What becomes of the folder an agent has of an app that is deleted (ADR 0412 §2, ADR 0414 §6): what the platform wrote goes,
 * and what somebody changed or made stays. The computer's runner is the real one, on a disk.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, renameSync } from "node:fs";
import path from "node:path";
import { APP_FOLDER_LET_GO_PROTOCOL } from "@agenteschat/adapters/machine-protocol";
import { eq, schema } from "@agenteschat/db";
import { MachineOfflineError, MachineRequestError, pruneAppFolders } from "@agenteschat/engine";
import { APP } from "../../../../packages/adapters/test/app-build-contract";
import { removeWorkspaceApp } from "../../../../packages/engine/src/workspace-apps/deletion";
import { createFolderRemovals } from "../../../../packages/engine/src/workspace-apps/folder-records";
import { computersLetGo } from "../../../../packages/engine/src/workspace-apps/let-go";
import { codeOf, EXTRA, everything, onComputer, put, read } from "./app-folder-harness";

setDefaultTimeout(60_000);
const it = onComputer();
const { machines, workspaceApps, workspaceAppFolders } = schema;

/** As its owner's click does, but for its code's log-out. */
async function deleted(handle = "orders") {
  const { db, org } = it.f;
  const [app] = await db.select().from(workspaceApps).where(eq(workspaceApps.handle, handle));
  await removeWorkspaceApp({ db }, { id: app?.id ?? "", orgId: org.id });
}
/** The workers' tick. */
const tick = () => createFolderRemovals({ db: it.f.db, machines: it.hub() }).work();
const computer = (set: Partial<typeof machines.$inferInsert>) =>
  it.f.db.update(machines).set(set).where(eq(machines.id, it.machine.id));
const askedAgain = () => it.f.db.update(workspaceAppFolders).set({ askedAt: new Date(Date.now() - 3 * 60_000) });

test("a folder nobody changed goes with its app, and another app's stays", async () => {
  const { folder } = await it.fetched();
  const other = await it.fetched("Sales");
  const before = everything(other.folder);
  await tick();
  expect(existsSync(folder)).toBe(true);
  await deleted();
  await tick();
  expect(existsSync(folder)).toBe(false);
  expect(everything(other.folder)).toEqual(before);
});

test("what somebody changed or added stays as it is, and the agent is told that the app is gone", async () => {
  const { ctx, folder, submit, fetch } = await it.fetched();
  const mine = {
    "source/index.ts": `${APP["index.ts"]}\n// mine\n`,
    "source/lib/extra.ts": EXTRA,
    "notes.md": "# Mine",
  };
  for (const [file, text] of Object.entries(mine)) put(folder, file, text);
  await deleted();
  // Before its computer let go as after it.
  expect(codeOf(await submit())).toBe("workspace_app.deleted");
  await tick();
  expect(everything(folder)).toEqual(mine);
  for (const answer of [await submit(), await fetch(), await fetch({ set_aside: true })]) {
    expect(codeOf(answer)).toBe("workspace_app.deleted");
    expect(answer.content).toContain(path.basename(folder).slice(-8));
  }
  expect(everything(folder)).toEqual(mine);
  // One that never was is no deleted one.
  expect(codeOf(await it.call(ctx, "fetch_app", { app: "nothing" }))).toBe("workspace_app.not_found");
});

test("a file that was edited and submitted is still its writer's, and one the platform wrote over it goes", async () => {
  const { ctx, app, folder, submit, fetch } = await it.fetched();
  put(folder, "source/lib/mine.ts", EXTRA);
  put(folder, "source/lib/both.ts", "export const both = 1;\n");
  expect(codeOf(await submit())).toBe("done");
  expect(codeOf(await it.change(ctx, app, { "lib/both.ts": "export const both = 2;\n" }, 2))).toBe("done");
  expect(codeOf(await fetch())).toBe("done");
  expect(read(folder, "source/lib/both.ts")).toContain("2");
  await deleted();
  await tick();
  expect(everything(folder)).toEqual({ "source/lib/mine.ts": EXTRA });
});

test("a folder set aside is the agent's own, with all that is in it", async () => {
  const { folder, fetch } = await it.fetched();
  put(folder, "source/lib/mine.ts", EXTRA);
  const before = everything(folder);
  expect(codeOf(await fetch({ set_aside: true }))).toBe("done");
  await deleted();
  await tick();
  expect(existsSync(folder)).toBe(false);
  expect(everything(`${folder}.aside-1`)).toEqual(before);
});

test("a computer that is off, or whose runner doesn't know how yet, lets go once it is back", async () => {
  const { folder } = await it.fetched();
  await deleted();
  await computer({ online: false });
  await tick();
  // Its row says it is there, and it isn't.
  await computer({ online: true });
  it.runner.before = () => {
    throw new MachineOfflineError("Studio", null);
  };
  await tick();
  it.runner.before = () => {
    throw new MachineRequestError("internal", "The disk is full");
  };
  await tick();
  it.runner.before = undefined;
  await askedAgain();
  await computer({ protocol: APP_FOLDER_LET_GO_PROTOCOL - 1 });
  await tick();
  expect(existsSync(folder)).toBe(true);
  await computer({ protocol: APP_FOLDER_LET_GO_PROTOCOL });
  await tick();
  expect(existsSync(folder)).toBe(false);
  // Done, it is asked nothing more, and after a while nobody knows of the app.
  it.runner.before = () => {
    throw new Error("asked again");
  };
  await tick();
  await it.f.db.update(workspaceAppFolders).set({ doneAt: new Date(Date.now() - 100 * 86_400_000) });
  await pruneAppFolders(it.f.db);
  expect(await it.f.db.$count(workspaceAppFolders)).toBe(0);
});

test("an app deleted while its files come in leaves none of them", async () => {
  const { app, folder, ctx, fetch } = await it.fetched();
  await it.change(ctx, app, { "lib/extra.ts": EXTRA }, 1);
  let isDeleted = false;
  it.runner.before = async (request) => {
    if (isDeleted || request.op !== "app.folder" || request.action !== "write") return;
    isDeleted = true;
    await deleted();
    // Its computer lets go of what is there by now, and the rest is written after.
    await tick();
    expect(existsSync(folder)).toBe(false);
  };
  await fetch();
  expect(Object.keys(everything(folder))).toContain("source/lib/extra.ts");
  await tick();
  expect(isDeleted).toBe(true);
  expect(existsSync(folder)).toBe(false);
});

test("a deleted agent's folder is left with its other files", async () => {
  const { folder } = await it.fetched();
  await it.f.db.update(schema.agents).set({ deletedAt: new Date() }).where(eq(schema.agents.id, it.f.agent.id));
  await deleted();
  it.runner.before = () => {
    throw new Error("the computer was asked as an agent that is gone");
  };
  await tick();
  expect(existsSync(folder)).toBe(true);
});

test("a workspace that goes has its computers let go of the folders too, and waits for none that says nothing", async () => {
  const { folder } = await it.fetched();
  const other = await it.fetched("Sales");
  renameSync(path.join(other.folder, "source/index.ts"), path.join(other.folder, "source/mine.ts"));
  await deleted();
  await deleted("sales");
  const { db, org } = it.f;
  await computersLetGo({ db, hub: { call: () => new Promise(() => {}) } as never }, org.id, 50);
  expect(existsSync(folder)).toBe(true);
  await askedAgain();
  await computersLetGo({ db, hub: it.hub() }, org.id, 10_000);
  expect(existsSync(folder)).toBe(false);
  expect(everything(other.folder)).toEqual({ "source/mine.ts": APP["index.ts"] as string });
});
