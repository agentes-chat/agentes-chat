import { createHash, X509Certificate } from "node:crypto";
import { isIPv4 } from "node:net";
import { connect } from "node:tls";
import { isObject } from "@agenteschat/adapters/machine-protocol";

/** Wire runs on the computer itself or at a specific, manually verified Tailscale address. */
export type WireHost = { host: string; port: number; pin?: string };
export function wireHost(value: unknown): WireHost | undefined {
  if (!isObject(value)) return;
  const { host = "127.0.0.1", port, securityKey } = value;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return;
  if (typeof host !== "string" || !isIPv4(host)) return;
  let pin: string | undefined;
  if (securityKey !== undefined) {
    if (typeof securityKey !== "string" || !/^(?:[\da-f]{64}|(?:[\da-f]{2}:){31}[\da-f]{2})$/i.test(securityKey))
      return;
    pin = securityKey.replaceAll(":", "").toLowerCase();
  }
  if (host !== "127.0.0.1") {
    const [a, b] = host.split(".").map(Number);
    if (!pin || a !== 100 || b === undefined || b < 64 || b > 127 || host === "100.100.100.200") return;
  }
  return { host, port, pin };
}

export class WireFailure extends Error {
  constructor(readonly status: number) {
    super("Maestri Wire request failed");
  }
}

const maxResponse = 8 * 1024 * 1024;

/** Each Wire request has a fresh connection and a single JSON response (HTTP/1.1, Connection: close). */
function response(data: Buffer): unknown {
  const end = data.indexOf("\r\n\r\n");
  if (end < 0 || end > 16384) throw new WireFailure(502);
  const headers = data.toString("latin1", 0, end);
  const status = Number(/^HTTP\/1\.1 (\d{3})\b/.exec(headers)?.[1]);
  if (!(status >= 200 && status < 300)) throw new WireFailure(status || 502);
  let body = data.subarray(end + 4);
  const length = /\r\ncontent-length:\s*(\d+)/i.exec(headers)?.[1];
  if (length && Number(length) !== body.length) throw new WireFailure(502);
  if (/\r\ntransfer-encoding:/i.test(headers)) {
    if (length || !/\r\ntransfer-encoding:\s*chunked(?:\r\n|$)/i.test(headers)) throw new WireFailure(502);
    const chunks: Buffer[] = [];
    let at = 0;
    for (;;) {
      const line = body.indexOf("\r\n", at);
      if (line < at || line - at > 8 || chunks.length > 8192) throw new WireFailure(502);
      const size = body.toString("ascii", at, line);
      if (!/^[0-9a-f]+$/i.test(size)) throw new WireFailure(502);
      const n = Number.parseInt(size, 16);
      at = line + 2;
      if (body[at + n] !== 13 || body[at + n + 1] !== 10) throw new WireFailure(502);
      if (!n) break;
      chunks.push(body.subarray(at, at + n));
      at += n + 2;
    }
    body = Buffer.concat(chunks);
  }
  return body.length ? JSON.parse(body.toString("utf8")) : null;
}

/**
 * Wire's certificate is self-signed. Check the SPKI on the same TLS socket before sending even a header.
 * No proxy, redirect, DNS, connection reuse or automatic write retry. Only the initial, unauthenticated
 * GET on loopback may learn a key. A changed key requires a new pairing.
 */
export function wireRequest(
  peer: WireHost,
  signal: AbortSignal,
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: Record<string, unknown>,
  token?: string,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    if (!peer.pin && (peer.host !== "127.0.0.1" || method !== "GET" || path !== "/api/info" || token || body))
      throw new WireFailure(495);
    if ((!path.startsWith("/api/") && path !== "/pair") || !/^[a-z0-9_/?=&.%-]+$/i.test(path))
      throw new WireFailure(400);
    const { host, port } = peer;
    const sock = connect({ host, port, minVersion: "TLSv1.2", rejectUnauthorized: false });
    const chunks: Buffer[] = [];
    let size = 0;
    function abort() {
      sock.destroy();
      reject(new WireFailure(503));
    }
    const timer = setTimeout(abort, 15000);
    signal.addEventListener("abort", abort, { once: true });
    sock.once("close", () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(new WireFailure(503)); // A close without a complete reply.
    });
    sock.once("error", abort);
    sock.once("secureConnect", () => {
      try {
        const key = new X509Certificate(sock.getPeerCertificate().raw).publicKey.export({
          type: "spki",
          format: "der",
        });
        const pin = createHash("sha256").update(key).digest("hex");
        if (peer.pin && pin !== peer.pin) throw new WireFailure(495);
        peer.pin = pin;
        const data = body ? JSON.stringify(body) : "";
        const headers = [
          `${method} ${path} HTTP/1.1`,
          `Host: ${host}:${port}`,
          "Connection: close",
          "Accept: application/json",
          ...(token ? [`Authorization: Bearer ${token}`] : []),
          ...(method !== "GET" ? ["Content-Type: application/json", `Content-Length: ${Buffer.byteLength(data)}`] : []),
        ];
        sock.write([...headers, "", data].join("\r\n"));
      } catch {
        reject(new WireFailure(495));
        sock.destroy();
      }
    });
    sock.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxResponse) return abort();
      chunks.push(chunk);
    });
    sock.once("end", () => {
      try {
        resolve(response(Buffer.concat(chunks)));
      } catch (error) {
        reject(error instanceof WireFailure ? error : new WireFailure(502));
      } finally {
        sock.destroy();
      }
    });
  });
}
