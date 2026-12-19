/**
 * `main.ts transfer-workspace`: the command line of `transferWorkspace`. The source database's address comes from
 * `SOURCE_DATABASE_URL` (never an argument, so its password stays out of the process list and shell history).
 *
 *   transfer-workspace --source-org <id> --target-org <id>
 *     [--merge-agent <source handle>=<handle here>]...  agents to merge whose handles differ
 *     [--map-user <source email>=<email here>]...       people whose email differs
 *     [--replace-text <old>=<new>]...                   the old server's address → this one's
 *     [--rename-suffix <word>]                          added to a taken skill or wiki slug (default `moved`)
 *     [--source-files <folder> | db | s3]               where the source's files are (s3: SOURCE_S3_* variables)
 *     [--same-server]                                   the source workspace is on this server too: deleted here first
 *     [--commit]                                        writes; without it, a dry run
 */
import { createDiskBlobStore, createPostgresBlobStore, createS3BlobStore } from "@agenteschat/adapters";
import { loadConfig } from "@agenteschat/config";
import { createDatabase } from "@agenteschat/db";
import { platformBlobStore } from "./start";
import { transferWorkspace } from "./workspace-transfer";

function pairs(values: string[], flag: string): [string, string][] {
  return values.map((v) => {
    const at = v.indexOf("=");
    if (at <= 0) throw new Error(`${flag} takes <from>=<to>, got ${v}`);
    return [v.slice(0, at), v.slice(at + 1)];
  });
}

export async function runTransferCommand(args: string[]): Promise<number> {
  const many = new Map<string, string[]>();
  const flags = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--commit" || arg === "--same-server") {
      flags.add(arg);
      continue;
    }
    const value = args[i + 1];
    if (!arg.startsWith("--") || value === undefined) {
      process.stderr.write(`Unknown or incomplete argument: ${arg}\n`);
      return 2;
    }
    many.set(arg, [...(many.get(arg) ?? []), value]);
    i++;
  }
  const one = (flag: string) => many.get(flag)?.at(-1);
  const sourceOrgId = one("--source-org");
  const targetOrgId = one("--target-org");
  const sourceUrl = process.env.SOURCE_DATABASE_URL;
  if (!sourceOrgId || !targetOrgId || !sourceUrl) {
    process.stderr.write("Needs --source-org, --target-org and SOURCE_DATABASE_URL.\n");
    return 2;
  }

  const config = loadConfig();
  const target = createDatabase({ url: config.DATABASE_URL, poolMax: 2 });
  const source = createDatabase({ url: sourceUrl, poolMax: 2 });
  try {
    const where = one("--source-files");
    const env = process.env;
    const sourceFiles =
      where === undefined
        ? null
        : where === "db"
          ? createPostgresBlobStore(source.db)
          : where === "s3"
            ? createS3BlobStore({
                endpoint: env.SOURCE_S3_ENDPOINT ?? "",
                region: env.SOURCE_S3_REGION ?? "auto",
                bucket: env.SOURCE_S3_BUCKET ?? "",
                accessKeyId: env.SOURCE_S3_ACCESS_KEY_ID ?? "",
                secretAccessKey: env.SOURCE_S3_SECRET_ACCESS_KEY ?? "",
                pathStyle: env.SOURCE_S3_PATH_STYLE === "true",
              })
            : createDiskBlobStore(where);
    const report = await transferWorkspace({
      source: source.db,
      target: target.db,
      sourceOrgId,
      targetOrgId,
      mergeAgents: Object.fromEntries(pairs(many.get("--merge-agent") ?? [], "--merge-agent")),
      mapUsers: Object.fromEntries(pairs(many.get("--map-user") ?? [], "--map-user")),
      replaceText: pairs(many.get("--replace-text") ?? [], "--replace-text"),
      renameSuffix: one("--rename-suffix") ?? "moved",
      sameServer: flags.has("--same-server"),
      commit: flags.has("--commit"),
      files: sourceFiles ? { source: sourceFiles, target: platformBlobStore(config, target.db) } : undefined,
      log: (line) => process.stderr.write(`${line}\n`),
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.stderr.write(report.committed ? "Committed.\n" : "Dry run: nothing was written. Add --commit to write.\n");
    await new Promise((resolve) => process.stdout.write("", resolve));
    return report.problems.length ? 1 : 0;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    await source.close();
    await target.close();
  }
}
