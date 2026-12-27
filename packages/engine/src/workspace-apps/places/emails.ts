/** What an app that asks for people's email addresses says of them in what the server keeps: nothing (ADR 0409 §6). */
import type { AppVersion } from "../versions";

type Declaration = AppVersion["declaration"];

export const asksForEmails = ({ needs = {} }: { needs?: Declaration["needs"] }): boolean =>
  Object.values(needs).some((one) => one.need === "directory" && one.emails === true);

/**
 * Anything shaped as an address, also as a link has it. Not only those the call read: the app keeps what it read, and says it
 * in another call. A name before the sign is 64 characters at most, which holds the search to one look at each.
 */
const ADDRESS = /[^\s@<>()[\]{}"',;:]{1,64}(?:@|%40)[^\s@<>()[\]{}"',;:]+/gi;
export const withoutEmails = (text: string): string => text.replace(ADDRESS, "•••");
