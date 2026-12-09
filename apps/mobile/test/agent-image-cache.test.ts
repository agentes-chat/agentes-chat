import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentImageCacheKey, leftAWorkspace, mayShowAgentImage, workspacesLeft } from "../src/agent/image-cache";

const source = (path: string) => readFileSync(join(import.meta.dir, "../src", path), "utf8");

const ORG = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const OTHER = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";
const AGENT = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d";
const image = `/api/app/agent-images/${ORG}/${AGENT}/0123456789abcdef.webp`;

describe("an agent's own image in the phone's memory (ADR 0282)", () => {
  test("kept under the session that loaded it, never under its cookie as is", () => {
    const uri = `https://chat.example.com${image}`;
    const ana = agentImageCacheKey(uri, "session=ana");
    expect(ana).toStartWith(`${uri}#`);
    expect(ana).not.toContain("session=ana");
    expect(agentImageCacheKey(uri, "session=ana")).toBe(ana);
    expect(agentImageCacheKey(uri, "session=bia")).not.toBe(ana);
  });

  test("shown only for a workspace the person is still in, once their workspaces are known", () => {
    expect(mayShowAgentImage(image, undefined)).toBe(true);
    expect(mayShowAgentImage(image, [ORG, OTHER])).toBe(true);
    // Removed: the memory may still hold it, and it shows no more.
    expect(mayShowAgentImage(image, [OTHER])).toBe(false);
    expect(mayShowAgentImage(image, [])).toBe(false);
  });

  test("the memory empties when a workspace leaves the list, not when one joins it", () => {
    expect(leftAWorkspace(null, [ORG])).toBe(false);
    expect(leftAWorkspace([ORG], [ORG, OTHER])).toBe(false);
    expect(leftAWorkspace([ORG, OTHER], [OTHER])).toBe(true);
    expect(leftAWorkspace([ORG], [])).toBe(true);
  });

  test("followed list after list: unknown changes nothing, and losing the last workspace empties it", () => {
    const left = workspacesLeft();
    expect(left(undefined)).toBe(false);
    expect(left([ORG, OTHER])).toBe(false);
    expect(left(undefined)).toBe(false);
    expect(left([ORG])).toBe(true);
    expect(left([ORG])).toBe(false);
    expect(left([])).toBe(true);
  });

  test("emptied by the org provider, which stays when losing the last workspace unmounts every image", () => {
    // The app's screens (and every image in them) unmount once no workspace is left (`AppLayout`): a clean run by an
    // image would never see the list that lost it.
    expect(source("providers/org.tsx")).toContain("useForgetLeftWorkspaces(organizations);");
    expect(source("agent/forget-images.ts")).toContain("Image.clearMemoryCache()");
    expect(source("agent/AgentImage.tsx")).not.toContain("clearMemoryCache");
    expect(source("agent/AgentImage.tsx")).not.toContain("useForgetLeftWorkspaces(");
  });
});

describe("the workspace's export on the phone", () => {
  test("read whole, so what it left out shows as it is shared; too large for one file, why", () => {
    const screen = source("features/settings/ImportScreen.tsx");
    expect(screen).toContain("api.imports.exportBundle(orgId)");
    expect(screen).toContain("exportLeftOutLines(t, bundle.leftOut)");
    expect(screen).toContain('error.code === "export.too_large"');
    expect(screen).not.toContain("downloadFileAsync");
  });
});
