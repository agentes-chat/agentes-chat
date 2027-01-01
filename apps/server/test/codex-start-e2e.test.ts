import { expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { MACHINE_PROTOCOL_VERSION, type RunnerAccess } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { connectUrl } from "../runner/config";
import { RunnerConnection } from "../runner/connection";
import { type Browser, browser, createTestServer, listen, pairComputer, seedOrg, signUp } from "./harness";
import { removeDirs, tempDir, waitFor } from "./runner/helpers";

// Only the CLI is scripted. The app posts to the channel, the worker sends the turn over the socket,
// and the paired runner has to stop the first process before the reply can come from the second.
test.skipIf(process.platform === "win32")(
  "a silent Codex start gives the channel one answer on a fresh default thread",
  async () => {
    const t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
    const server = listen(t);
    const workspace = tempDir("codex-start-");
    let runner: RunnerConnection | undefined;
    try {
      const owner = browser(t);
      await signUp(owner, "owner@example.com");
      const org = await seedOrg(owner);
      const api = (route: string, init?: Parameters<Browser>[1]) =>
        owner(`/api/app/organizations/${org.orgId}${route}`, init);
      const computer = { os: "linux" as const, arch: "x64", hostname: "box", version: "0.1.0" };
      const machine = await pairComputer(t, api, computer);
      const model = "gpt-6.1-sol";
      await t.db
        .update(schema.agents)
        .set({ machineId: machine.machineId, brain: "codex", brainModel: model })
        .where(eq(schema.agents.id, org.agentId));
      const access: RunnerAccess = {
        folders: [],
        tools: { claude: false, codex: true, commands: true, desktop: false, terminal: false },
      };
      const version = "codex-cli 0.166.0";
      const attempts: string[] = [];
      let selected: ChildProcess | undefined;
      runner = new RunnerConnection({
        url: connectUrl(`http://127.0.0.1:${server.port}`),
        token: machine.token,
        info: {
          ...computer,
          protocol: MACHINE_PROTOCOL_VERSION,
          workspace,
          exec: true,
          access,
          executors: { codex: { version } },
        },
        context: {
          workspaceReal: workspace,
          exec: true,
          token: machine.token,
          access: () => access,
          codex: {
            runnerHome: workspace,
            runs: new Map(),
            codexVersion: () => version,
            spawn: (_, args, options) => {
              const first = args.includes(model);
              const stopped = selected?.signalCode != null;
              attempts.push(first ? "selected" : args.includes("resume") ? "resumed" : stopped ? "default" : "overlap");
              const script = [
                "cat >/dev/null",
                `echo '{"type":"thread.started","thread_id":"01a1463b-6712-7b53-9f12-2499fb614d2d"}'`,
                `echo '{"type":"turn.started"}'`,
                first
                  ? "exec sleep 120"
                  : `echo '{"type":"item.completed","item":{"type":"agent_message","id":"answer","text":"Bom dia!"}}'`,
                `echo '{"type":"turn.completed","usage":{"input_tokens":5,"cached_input_tokens":0,"output_tokens":3}}'`,
              ];
              const child = spawn("sh", ["-c", script.join("\n")], options);
              if (first) selected = child;
              return child;
            },
          },
        },
      });
      void runner.run();
      await waitFor(() => !!runner?.online);
      const messages = `/channels/${org.channelId}/messages`;
      expect((await api(messages, { json: { body: "@dev oi" } })).status).toBe(201);
      await t.drain();
      const listed = (await (await api(messages)).json()) as { messages: { author: { type: string }; body: string }[] };
      expect(attempts).toEqual(["selected", "default"]);
      expect(listed.messages.filter((m) => m.author.type === "agent").map((m) => m.body)).toEqual(["Bom dia!"]);
    } finally {
      runner?.stop();
      await Promise.race([server.stop(true), Bun.sleep(500)]);
      await t.close();
      removeDirs([workspace]);
    }
  },
  75000,
);
