import type { ConnectionAudience } from "../api/types";

/** A person or a role a team app can be opened to. */
export interface AudienceSubject {
  kind: "person" | "role";
  id: string;
}

const listOf = (kind: AudienceSubject["kind"]) => (kind === "person" ? "userIds" : "roleIds");

/** Whether a person or a role is named on an app's list. */
export const inAudience = (a: ConnectionAudience, s: AudienceSubject) => a[listOf(s.kind)].includes(s.id);

/** The app opened to a person or a role by name, or closed to them. */
export function withInAudience(a: ConnectionAudience, s: AudienceSubject, on: boolean): ConnectionAudience {
  const key = listOf(s.kind);
  const rest = a[key].filter((id) => id !== s.id);
  return { ...a, [key]: on ? [...rest, s.id] : rest };
}

/** The same people and roles, in whatever order they were added. A list nobody reads (everyone uses it) counts too. */
export function sameAudience(a: ConnectionAudience, b: ConnectionAudience) {
  const same = (x: string[], y: string[]) => x.length === y.length && x.every((id) => y.includes(id));
  return a.everyone === b.everyone && same(a.roleIds, b.roleIds) && same(a.userIds, b.userIds);
}
