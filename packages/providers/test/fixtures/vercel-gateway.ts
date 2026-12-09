import { expect } from "bun:test";

export function fakeVercelEndpoints(id: string) {
  const maker = id.split("/")[0];
  return Response.json({ data: { endpoints: [{ provider_name: maker === "spacexai" ? "xai" : maker, status: 0 }] } });
}

export function fakeVercelChat(chunks: unknown[]) {
  return new Response(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

export function checkedVercelFetch(
  key: string,
  handle: (path: string, body: Record<string, unknown>) => Response | Promise<Response>,
): typeof fetch {
  return (async (input, init) => {
    expect(init?.verbose).toBe(false);
    const request = input instanceof Request ? input : new Request(input.toString());
    const { origin, pathname } = new URL(request.url);
    expect(origin).toBe("https://ai-gateway.vercel.sh");
    if (request.method === "GET") {
      expect([...request.headers]).toEqual([]);
      expect(pathname).toMatch(/^\/v1\/models(?:\/[\w.-]+\/[\w.:-]+\/endpoints)?$/);
      expect(request.body).toBeNull();
      return handle(pathname, {});
    }
    expect(request.method).toBe("POST");
    expect(["/v1/chat/completions", "/v1/messages"]).toContain(pathname);
    const messages = pathname === "/v1/messages";
    expect([...request.headers]).toEqual([
      ...(messages ? [["anthropic-version", "2023-06-01"]] : []),
      ["authorization", `Bearer ${key}`],
      ["content-type", "application/json"],
    ]);
    const body = (await request.json()) as Record<string, unknown>;
    const options = body.providerOptions as {
      gateway: { only: string[]; models?: string[]; zeroDataRetention?: true };
    };
    expect(Object.keys(options)).toEqual(["gateway"]);
    expect(Object.keys(options.gateway).sort()).toEqual([
      ...(options.gateway.models ? ["models"] : []),
      "only",
      ...(options.gateway.zeroDataRetention ? ["zeroDataRetention"] : []),
    ]);
    expect(Object.keys(body).sort()).toEqual(
      ["max_tokens", "messages", "model", "providerOptions", "stream", "system"]
        .filter((name) => messages || name !== "system")
        .concat(
          messages
            ? ["cache_control", "output_config", "thinking", "tools"].filter((name) => Object.hasOwn(body, name))
            : ["stream_options", "reasoning_effort", "response_format", "tools"].filter((name) =>
                Object.hasOwn(body, name),
              ),
        )
        .sort(),
    );
    return handle(pathname, body);
  }) as typeof fetch;
}
