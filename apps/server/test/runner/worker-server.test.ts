import { expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { proxyBaseAt } from "../../runner/git";
import type { WorkerState } from "../../runner/supervisor";
import { WorkerLink } from "../../runner/worker";

const BASE = "https://agentes.tail1234.ts.net/api/git/org-1/conn-1/";

function stateOf(frame: Record<string, unknown>) {
  const fromRoot = new PassThrough();
  const link = new WorkerLink(fromRoot, new PassThrough());
  const got: WorkerState[] = [];
  link.onState = (state) => got.push(state);
  fromRoot.write(
    `${JSON.stringify({
      type: "worker.state",
      access: { folders: [], tools: { claude: false, codex: false, commands: true } },
      paused: { paused: false },
      limits: {},
      ...frame,
    })}\n`,
  );
  return new Promise<WorkerState>((resolve) => setImmediate(() => resolve(got[0] as WorkerState)));
}

test("a system-mode worker reaches the git proxy where root reaches the server, not at its public name", async () => {
  const state = await stateOf({ server: "http://127.0.0.1:3000" });
  expect(state.server).toBe("http://127.0.0.1:3000");
  expect(proxyBaseAt(BASE, state.server)).toBe("http://127.0.0.1:3000/api/git/org-1/conn-1/");
});

test("a worker takes no server address that isn't plain http(s)", async () => {
  for (const server of ["file:///etc/passwd", "https://user:pass@example.com", "not a url", 42]) {
    expect((await stateOf({ server })).server).toBeUndefined();
  }
  expect((await stateOf({})).server).toBeUndefined();
});
