import path from "node:path";
import { isObject } from "@agenteschat/adapters/machine-protocol";
import { readJson, writeJson } from "./json-file";

/**
 * Which of its connections to a workspace each app's Visits came over (ADR 0411 §7). A runner's home may be connected to
 * another workspace, or another server, after this one: when the server says that this computer was let go, what goes is
 * the apps' of that connection alone. It is noted before anything of an app is made here.
 */
export class VisitApps {
  private readonly file: string;

  /** `machineId`: this connection's, which its server gave it. In system mode the home is root's. */
  constructor(
    home: string,
    private readonly machineId: string,
  ) {
    this.file = path.join(home, "visit-apps.json");
  }

  private all(): Record<string, unknown> {
    const listed = readJson(this.file);
    return isObject(listed) ? listed : {};
  }
  note(app: string) {
    const all = this.all();
    if (all[app] !== this.machineId) writeJson(this.file, { ...all, [app]: this.machineId });
  }
  /** Nothing of it is here any more. */
  forget(app: string) {
    const { [app]: known, ...rest } = this.all();
    if (known !== undefined) writeJson(this.file, rest);
  }
  /** Those of this connection. */
  mine(): string[] {
    return Object.entries(this.all()).flatMap(([app, machineId]) => (machineId === this.machineId ? [app] : []));
  }
}

/** The server said that this computer was let go: all that this connection's apps kept here goes. */
export async function letGoOfApps(
  apps: VisitApps,
  visits: { forget(app: string): Promise<unknown> },
  log: (line: string) => void,
): Promise<void> {
  const its = apps.mine();
  if (its.length === 0) return;
  const said = await Promise.allSettled(its.map((app) => visits.forget(app)));
  const failed = said.flatMap((one) => (one.status === "rejected" ? [String(one.reason)] : []));
  log(`let go of what ${its.length - failed.length} of the workspace's apps kept here`);
  for (const why of failed) log(`what an app kept here stays: ${why}`);
}
