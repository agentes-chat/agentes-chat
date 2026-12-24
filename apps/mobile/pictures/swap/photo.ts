import { type PhotoSource, photoSource as real } from "../../src/lib/photo";

export type { PhotoSource };

/** A made-up person's picture is in the world itself (`data:`): the app's own rule for everything else. */
export function photoSource(url: string | null | undefined, apiBase: string, headers: Record<string, string>) {
  return url?.startsWith("data:image/") ? { uri: url } : real(url, apiBase, headers);
}
