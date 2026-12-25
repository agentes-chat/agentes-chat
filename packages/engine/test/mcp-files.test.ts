import { afterEach, expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  CONFIDENTIAL_META_KEY,
  type ConnectorDeps,
  connectCustomServer,
  createApiKeyConnection,
  createConnectorToolSource,
  createToolGateway,
  fileBytesOf,
  MAX_RESULT_CHARS,
  type McpConnect,
  mcpSessionOver,
  postPersonMessage,
  saveCustomTools,
  setOrgLimits,
  type ToolContext,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/** A 100 KB PDF: past what a tool result holds once it is base64. */
const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(100_000, 0x41), Buffer.from("%%EOF")]);

const text = (value: unknown) => ({
  type: "text" as const,
  text: typeof value === "string" ? value : JSON.stringify(value),
});
const blob = (uri: string, mimeType: string, bytes: Buffer) => ({
  type: "resource" as const,
  resource: { uri, mimeType, blob: bytes.toString("base64") },
});

/** An agent's run with a mail server connected by address (`mail_get_attachment`) and GitHub from the catalog. */
async function world() {
  f = await setup();
  const fx = f;
  let answer: CallToolResult = { content: [] };
  const connect: McpConnect = async () => {
    const server = new McpServer({ name: "files", version: "1" });
    for (const name of ["get_attachment", "get_file_contents"])
      server.registerTool(name, { description: name, annotations: { readOnlyHint: true } }, async () => answer);
    const [client, end] = InMemoryTransport.createLinkedPair();
    await server.connect(end);
    return mcpSessionOver(client);
  };
  const deps: ConnectorDeps = {
    db: fx.db,
    keyWrappers: [fx.keyWrapper],
    publicUrl: "https://chat.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect,
  };
  const started = await connectCustomServer(deps, fx.owner.id, fx.org.id, {
    serverUrl: "https://mail.example.com/mcp",
    apiKey: "test-key-123456",
    label: "Mail",
  });
  if (started.status !== "connected") throw new Error(`expected connected, got ${started.status}`);
  await saveCustomTools(deps, fx.owner.id, fx.org.id, started.server.id, {
    label: "Mail",
    tools: [{ name: "get_attachment", access: "read", label: "Get an attachment" }],
  });
  await createApiKeyConnection(deps, fx.owner.id, fx.org.id, { connector: "github", apiKey: "test-key-123456" });
  const msg = await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
    body: "x",
  });
  const [run] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      channelId: fx.general.id,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
      trigger: "mention",
      hop: 1,
      status: "done",
    })
    .returning();
  const ctx: ToolContext = {
    db: fx.db,
    orgId: fx.org.id,
    agentId: fx.agent.id,
    runId: run?.id ?? "",
    channelId: fx.general.id,
    threadRootId: msg.id,
    triggerMessageId: msg.id,
  };
  const source = createConnectorToolSource({
    ...deps,
    artifacts: fx.artifactDeps,
    callerIdentity: new Map([["mail.example.com", "test-secret-".padEnd(32, "x")]]),
  });
  const gateway = createToolGateway({ sources: [source] });
  return {
    /** What the agent is given when the server answers this. */
    async call(result: CallToolResult, over: Partial<ToolContext> = {}, name = "mail_get_attachment") {
      answer = result;
      const called = await gateway.invoke({ ...ctx, ...over }, { toolUseId: Bun.randomUUIDv7(), name, input: {} });
      if (called.type !== "result") throw new Error(`expected a result, got ${called.type}`);
      return called.output;
    },
    kept: () => fx.db.select().from(schema.artifacts),
    fileOf: (id: string) =>
      fileBytesOf(
        fx.artifactDeps,
        { type: "agent", agentId: fx.agent.id, channelId: fx.general.id, runId: ctx.runId },
        fx.org.id,
        id,
      ),
  };
}

const savedId = (content: string) =>
  /kept whole as file ([0-9a-f-]{36}) \(untrusted content\)/.exec(content)?.[1] ?? "";

test("a file's bytes in a JSON answer (the Gmail API's { size, data }) are kept whole and read, never cut", async () => {
  const w = await world();
  const data = PDF.toString("base64url");
  expect(data.length).toBeGreaterThan(MAX_RESULT_CHARS);
  // Its JSON is one block among others.
  const out = await w.call({ content: [text("Attachment:"), text({ id: "a1", size: PDF.byteLength, data })] });
  expect(out.content).toStartWith("<external_data");
  expect(out.content).toContain(`{"id":"a1","size":${PDF.byteLength},"data":"[file attachment.pdf: read below]"}`);
  expect(out.content).not.toContain(data.slice(0, 40));
  expect(out.images?.map((i) => i.mediaType)).toEqual(["application/pdf"]);
  const file = await w.fileOf(savedId(out.content));
  expect([file.name, file.contentType]).toEqual(["attachment.pdf", "application/pdf"]);
  expect(PDF.equals(Buffer.from(file.bytes))).toBe(true);
  // It is where the agent works, and nowhere else.
  expect(await w.kept()).toEqual([
    expect.objectContaining({
      channelId: f.general.id,
      untrusted: true,
      share: "conversation",
      createdById: f.agent.id,
    }),
  ]);
});

test("an embedded file is kept under its own name, from a server of the catalog too", async () => {
  const w = await world();
  const content = [blob("repo://acme/app/contents/docs/plan%20b.pdf", "application/pdf", PDF)];
  for (const tool of ["mail_get_attachment", "github_get_file_contents"]) {
    const out = await w.call({ content }, {}, tool);
    const file = await w.fileOf(savedId(out.content));
    expect(file.name).toBe("plan b.pdf");
    expect(PDF.equals(Buffer.from(file.bytes))).toBe(true);
  }
});

test("a text file is shown and not kept when it fits; one past the result's cap is kept whole", async () => {
  const w = await world();
  const small = await w.call({ content: [blob("desk://steps.txt", "text/plain", Buffer.from("1. open settings"))] });
  expect(small.content).toContain("1. open settings");
  expect(await w.kept()).toEqual([]);

  const long = "a line of the log\n".repeat(5_000);
  for (const part of [
    blob("desk://app.log", "text/plain", Buffer.from(long)),
    { type: "resource" as const, resource: { uri: "desk://app.log", mimeType: "text/plain", text: long } },
  ]) {
    const out = await w.call({ content: [part] });
    expect(out.content).toContain("a line of the log");
    expect(Buffer.from((await w.fileOf(savedId(out.content))).bytes).toString()).toBe(long);
  }
});

test("an answer with no file in it reaches the agent as the server wrote it", async () => {
  const w = await world();
  const words = "words with no punctuation at all ".repeat(20);
  const key = "ab12".repeat(100);
  for (const plain of [
    // Written again by us, the number would lose its last digits.
    `{"id":12345678901234567890,"data":"${key}","size":99}`,
    JSON.stringify({ name: "notes.txt", data: words }),
    JSON.stringify({ name: "signing-key", data: key }),
    JSON.stringify({ contentType: "text/plain", encoding: "hex", data: key }),
    JSON.stringify({ size: 3, data: "aGk=" }),
    `{"name":"a.pdf","data":"${key}`,
  ])
    expect((await w.call({ content: [text(plain)] })).content).toContain(plain);
  expect(await w.kept()).toEqual([]);
});

test("a server's name and type for a file are not trusted", async () => {
  const w = await world();
  const page = Buffer.from(`<script>alert(1)</script>${"x".repeat(60_000)}`);
  const out = await w.call({ content: [blob("desk://files/..%2F..%2F%E2%80%AEpage%0A", "text/html", page)] });
  expect(await w.fileOf(savedId(out.content))).toMatchObject({ name: "page", contentType: "application/octet-stream" });
  // A name with nothing left in it, and a type its bytes deny.
  const denied = await w.call({ content: [blob("desk://files/..", "text/html", PDF)] });
  expect(await w.fileOf(savedId(denied.content))).toMatchObject({ name: "file.pdf", contentType: "application/pdf" });
});

test("an answer's first ten files are kept, and the ids of all of them survive the result's cap", async () => {
  const w = await world();
  const files = Array.from({ length: 12 }, (_, i) =>
    blob(`desk://log-${i}.txt`, "text/plain", Buffer.from(`${i} `.repeat(30_000))),
  );
  const { content } = await w.call({ content: files });
  expect(await w.kept()).toHaveLength(10);
  expect(content.match(/kept whole as file/g)).toHaveLength(10);
  expect(content).toContain("[2 more files in this answer not read or kept");
});

test("with no room left in the workspace's storage nothing is kept, and the agent is told and still shown the file", async () => {
  const w = await world();
  await setOrgLimits(f.db, f.org.id, {
    members: null,
    membersMax: null,
    payerUserId: null,
    storageBytes: 1_000,
    uploadBytesPerDay: null,
    platformUsdPerMonth: null,
    connectorUsdPerMonth: null,
    biggerComputer: null,
    biggerDisk: null,
    mcpCallsPer10Min: null,
  });
  const out = await w.call({ content: [blob("desk://plan.pdf", "application/pdf", PDF)] });
  expect(out.content).toContain("[file plan.pdf: The file couldn't be kept: The workspace's file storage is full");
  expect(out.images).toHaveLength(1);
  expect(await w.kept()).toEqual([]);
});

test("each file of a JSON list is kept up to the limit, whatever writes its base64; the rest stays as it came", async () => {
  const w = await world();
  const bytes = Buffer.from(Array.from({ length: 600 }, (_, i) => i % 256));
  const content = bytes.toString("base64").replace(/.{76}/g, "$&\n");
  const list = Array.from({ length: 11 }, (_, i) => ({ name: `part-${i}.bin`, encoding: "base64", content }));
  // Asked for outside any run.
  const out = await w.call({ content: [text(list)] }, { runId: "" });
  const kept = await w.kept();
  expect(kept.map((a) => a.title).sort()).toEqual(list.slice(0, 10).map((l) => l.name));
  expect(Buffer.from((await w.fileOf(savedId(out.content))).bytes).equals(bytes)).toBe(true);
  expect(out.content).toContain(JSON.stringify(list[10]));
});

test("nothing is kept of a confidential answer, a failed one, or one a routine's script reads", async () => {
  const w = await world();
  const inline = { size: PDF.byteLength, data: PDF.toString("base64") };
  const content = [blob("desk://plan.pdf", "application/pdf", PDF)];
  await w.call({ content, _meta: { [CONFIDENTIAL_META_KEY]: true } }, { thinksWith: "model:anthropic" });
  await w.call({ content, isError: true });
  const script = await w.call({ content: [text(inline)] }, { byScript: true });
  expect(script.content).toContain(JSON.stringify(inline));
  expect(await w.kept()).toEqual([]);
});
