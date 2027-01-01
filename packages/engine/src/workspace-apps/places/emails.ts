/**
 * People's email addresses, kept out of the server's own record of an app that may be given them: its log, its errors, the
 * audit log (ADR 0409 §6). What the app writes for people, such as a post or a file, is the app's, and stays as it wrote it.
 */
import { type Executor, rowsOf, sql } from "@agenteschat/db";
import type { AppRef } from "../database/records";

/**
 * Anything shaped as an address, also as a link has it. Not only those the call read: the app keeps what it read, and says it
 * in another call. A name before the sign is 64 characters at most, which holds the search to one look at each. A line of a
 * stack is none: `render@page.js:12:34` in Safari and Firefox, `node_modules/@scope/name`, `name@1.2.3`.
 */
const ADDRESS =
  /[^\s@<>()[\]{}"',;:][^\s@<>()[\]{}",;:]{0,63}(?:@|%40)(?!(?:app|page)\.js:\d)(?:[\p{L}\p{N}-]+\.)+\p{L}[\p{L}\p{N}-]*/giu;
export const withoutEmails = (text: string): string => text.replace(ADDRESS, "•••");

/**
 * Those words with every address out, where any Version of the app ever asked for people's: one that asks no more still has
 * what an earlier one kept. An app that never did says the addresses it was given elsewhere.
 */
export async function hideEmails<Word extends string | null | undefined>(
  db: Executor,
  { id, orgId }: Pick<AppRef, "id" | "orgId">,
  words: readonly Word[],
): Promise<(Word | string)[]> {
  const hidden = words.map((word) => (word ? withoutEmails(word) : word));
  if (hidden.every((word, i) => word === words[i])) return [...words];
  const [row] = rowsOf<{ asked: boolean }>(
    await db.execute(sql`select exists (
    select 1 from workspace_app_versions v
    where v.org_id = ${orgId} and v.app_id = (select coalesce(a.test_of, a.id) from workspace_apps a where a.id = ${id})
      and jsonb_path_exists(v.declaration, '$.needs.* ? (@.need == "directory" && @.emails == true)')) as asked`),
  );
  return row?.asked ? hidden : [...words];
}
