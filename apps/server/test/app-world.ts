import { connect } from "node:net";
import { MACHINE_PROTOCOL_VERSION, type MachineRequest } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { newAppName, type ShownApp, setShownApps } from "@agenteschat/engine";
import { connectUrl } from "../runner/config";
import { pipeSocket } from "../runner/egress-share";
import { DataSockets } from "../runner/streams";
import { type Browser, browser, pairComputer, seedOrg, signUp, type TestServer } from "./harness";

export const CONTENT_HOST = "files.example.net";

/** An agent on a computer whose runner's own data sockets carry its app; `asked`: what the server asked of it. */
export async function appWorld(
  t: TestServer,
  port: number,
  closers: (() => unknown)[],
  {
    origin,
    host = CONTENT_HOST,
    starts = () => "ready",
  }: { origin?: string; host?: string; starts?: () => "starting" | "ready" | "failed" } = {},
) {
  const owner = browser(t, origin);
  await signUp(owner, "owner@example.com");
  const org = await seedOrg(owner);
  const api = (path: string, init?: Parameters<Browser>[1]) =>
    owner(`/api/app/organizations/${org.orgId}${path}`, init);
  const { machineId, token } = await pairComputer(t, api, {
    os: "linux",
    arch: "x64",
    hostname: "box",
    version: "0.1.0",
  });
  await t.db.update(schema.agents).set({ machineId }).where(eq(schema.agents.id, org.agentId));
  setShownApps({ host, orgs: [org.orgId] });

  const base = `http://127.0.0.1:${port}`;
  const data = new DataSockets({ url: connectUrl(base, "stream"), token });
  const asked: MachineRequest[] = [];
  const answer = async (request: MachineRequest) => {
    if (request.op === "app.start") return { state: starts() };
    if (request.op === "app.stop") return { stopped: true };
    if (request.op !== "app.dial") return undefined;
    const app = connect(request.port, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
      app.once("connect", () => resolve());
      app.once("error", reject);
    });
    app.pause();
    pipeSocket(app, await data.dial(request.streamId, "app"));
    return { connected: true };
  };
  const ws = new WebSocket(connectUrl(base, "connect"));
  closers.push(() => {
    data.closeAll();
    ws.close();
  });
  await new Promise<void>((resolve, reject) => {
    ws.onclose = (e) => reject(new Error(`closed ${e.code}`));
    ws.onopen = () =>
      ws.send(
        JSON.stringify({
          type: "hello",
          token,
          version: "0.1.0",
          protocol: MACHINE_PROTOCOL_VERSION,
          os: "linux",
          arch: "x64",
          hostname: "box",
          workspace: "/srv/agentes",
          exec: true,
          mode: "system",
          executors: {},
        }),
      );
    ws.onmessage = async (e) => {
      const frame = JSON.parse(String(e.data));
      if (frame.type === "welcome") resolve();
      if (frame.type !== "request") return;
      asked.push(frame);
      const failed = { ok: false, error: { code: "not_found", message: "nothing listens there" } };
      const reply = await answer(frame).then(
        (data) => data && { ok: true, data },
        () => failed,
      );
      if (reply) ws.send(JSON.stringify({ type: "result", id: frame.id, ...reply }));
    };
  });
  const show = async (port: number, more: Partial<typeof schema.shownApps.$inferInsert> = {}) => {
    const [app] = await t.db
      .insert(schema.shownApps)
      .values({
        orgId: org.orgId,
        agentId: org.agentId,
        machineId,
        channelId: org.channelId,
        name: newAppName(),
        title: "Sales board",
        port,
        start: "bun server.ts",
        ...more,
      })
      .returning();
    return app as ShownApp;
  };
  /** The computer goes: its socket closes and the server has seen it. */
  const leave = async () => {
    ws.close();
    for (let i = 0; i < 100 && t.engine.machineHub.isLocal(machineId); i++) await Bun.sleep(10);
  };
  return { owner, org, api, asked, show, machineId, leave };
}
