/** Where the pages of a Workspace app are: a route inside the app, and its address in the product (ADR 0410 §1). */
import { APP_PAGE_ROUTE_CHARS } from "@agenteschat/adapters/app-guards";
import type { WorkspaceAppHaltedOn, WorkspaceAppHaltedWhy } from "../api/types";

/**
 * Where a page may ask to move: a path inside its app, starting with one slash. Null for anything else, an outside address
 * and one that climbs out of the app's own among them.
 */
export function appRoute(path: unknown): string | null {
  if (typeof path !== "string" || path.length > APP_PAGE_ROUTE_CHARS) return null;
  // A browser drops some of these from an address and reads a backslash as a slash.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is refused
  if (!/^\/(?!\/)/.test(path) || /[\\\u0000-\u001f\u007f]/.test(path)) return null;
  const [before = ""] = path.split(/[?#]/);
  const climbs = before.split("/").some((part) => /^(\.|%2e){1,2}$/i.test(part.trim()));
  return climbs || !isWellFormed(before) || appAddress(path) === null ? null : path;
}
const isWellFormed = (path: string) => {
  try {
    decodeURIComponent(path);
    return true;
  } catch {
    return false;
  }
};

/** A route as the address bar holds it: what a browser would write in another way is written so here already. */
export function appAddress(route: string): string | null {
  try {
    return encodeURI(route).replace(/%25/g, "%");
  } catch {
    // Half of a character.
    return null;
  }
}

/** The sides of an app's own manage page (ADR 0401 §5), in their order. */
export const APP_TABS = ["reach", "tools", "versions", "activity", "data", "usage"] as const;
export type AppTab = (typeof APP_TABS)[number];
export const appTabOf = (tab: unknown): AppTab => APP_TABS.find((one) => one === tab) ?? "reach";

/** Of its executions, in the order their counts and their filter have them: what a person has to look at first. */
export const EXECUTION_STATES = ["halted", "running", "sleeping", "waiting", "done", "cancelled"] as const;
export const executionStateOf = (state: unknown) => EXECUTION_STATES.find((one) => one === state);

/** What Halted together, asked for in an address (`?function=&why=&step=`). Null: the address names none. */
export function haltedOnOf(search: { function?: unknown; why?: unknown; step?: unknown }): WorkspaceAppHaltedOn | null {
  const { function: name, why, step } = search;
  const known = HALTED_WHY.find((one) => one === why);
  return typeof name === "string" && name && known
    ? { function: name, why: known, step: typeof step === "string" && step ? step : null }
    : null;
}
const HALTED_WHY: readonly WorkspaceAppHaltedWhy[] = [
  "step_failed",
  "another_path",
  "body_failed",
  "too_many_steps",
  "too_old",
  "restored",
  "files_lost",
];

const enc = encodeURIComponent;
export const appPath = (orgId: string, app: string, route = "/") =>
  `/org/${enc(orgId)}/apps/${enc(app)}${route === "/" ? "" : (appAddress(route) ?? "")}`;
/** A side of an app's manage page, or the page of one of its webhooks (ADR 0406 §10). */
export const appManagePath = (orgId: string, app: string, at: { tab: AppTab } | { webhook: string }) =>
  `/org/${enc(orgId)}/app-manage/${enc(app)}${"tab" in at ? `?tab=${at.tab}` : `/webhooks/${enc(at.webhook)}`}`;
