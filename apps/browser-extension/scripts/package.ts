import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { zip } from "../../../packages/engine/src/zip";

// The optional download for a local web build. Only copy files from Vite's clean output directory.
const dir = resolve(import.meta.dir, "../dist");
const files = readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => {
    const path = resolve(entry.parentPath, entry.name);
    return [path.slice(dir.length + 1).replaceAll("\\", "/"), readFileSync(path)] as [string, Uint8Array];
  });
const archive = resolve(import.meta.dir, "../.data/agentes-chat-chromium.zip");
await Bun.write(archive, zip(files, { store: (path) => /\.(png|woff2)$/.test(path) }));
console.log(archive);
