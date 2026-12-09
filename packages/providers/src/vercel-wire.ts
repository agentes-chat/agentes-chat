import type { ModelInfo } from "./catalog";

export const VERCEL_API = "https://ai-gateway.vercel.sh";
export const VERCEL_MODEL_SLUG = /^[a-z0-9][a-z0-9.-]{0,63}\/[a-z0-9][a-z0-9._:-]{0,127}$/;
export const VERCEL_PROVIDER_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const vercelModelOf = (id: string) =>
  id.startsWith("vercel:") && VERCEL_MODEL_SLUG.test(id.slice(7)) ? id.slice(7) : null;
export const isVercelModel = (id: string) => vercelModelOf(id) !== null;

export interface VercelRoutingPolicy {
  models?: Record<string, { only?: string[]; fallbacks?: string[] }>;
  zeroDataRetention?: boolean;
}

export interface VercelUsage {
  finalProvider?: string;
  costNanoUsd?: number;
  marketCostNanoUsd?: number;
  isByok?: boolean;
}

export interface VercelWireOptions {
  info: ModelInfo;
  reasoningEffort?: string;
  providerOptions: { gateway: { only: string[]; models?: string[]; zeroDataRetention?: true } };
  onEvent(value: unknown): void;
}

// Only protocol headers go out, even if either SDK starts adding reporting headers of its own.
const PROTOCOL_HEADERS = ["authorization", "content-type", "accept", "anthropic-version"];

export function vercelFetch(http: typeof fetch): typeof fetch {
  return (async (input, init) => {
    const request = input instanceof Request ? new Request(input, init) : new Request(input.toString(), init);
    if (new URL(request.url).origin !== VERCEL_API) throw new Error("Unexpected Vercel AI Gateway origin");
    const headers = new Headers();
    for (const name of PROTOCOL_HEADERS) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    return http(new Request(request, { headers, redirect: "error" }));
  }) as typeof fetch;
}
