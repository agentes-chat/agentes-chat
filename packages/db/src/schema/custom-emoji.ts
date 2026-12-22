import { boolean, foreignKey, index, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { organizations } from "./tenancy";

/**
 * A workspace's own emoji (ADR 0329): a picture its admins uploaded under a short name (`:parrot:`), or an alias of
 * another of its emoji (`aliasOf`, which has no picture of its own). The picture is in the platform's blob store under
 * `orgs/{org_id}/custom-emoji/` (so it leaves with the workspace) and named by a hash of its bytes, so two names may
 * share one file. Members use them in the picker, as reactions (`message_reactions.reaction` = `:name:`) and as
 * `:name:` in a message's words.
 */
export const customEmojis = pgTable(
  "custom_emojis",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Lower case letters, digits, `_`, `+` and `-`, 1 to 64 (`CUSTOM_EMOJI_NAME` in `@agenteschat/ui/custom-emoji`). */
    name: text().notNull(),
    /** The emoji it stands for, in the same workspace; deleting that one deletes its aliases. Null: a picture. */
    aliasOf: uuid(),
    /** The picture's blob key; null for an alias. */
    blobKey: text(),
    /** `image/png`, `image/gif`, `image/jpeg` or `image/webp`, read from its bytes; null for an alias. */
    contentType: text(),
    /** A GIF of more than one frame, an animated PNG or an animated WebP: it plays where it shows. */
    animated: boolean().notNull().default(false),
    size: integer(),
    width: integer(),
    height: integer(),
    createdByUserId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.orgId, t.name),
    unique().on(t.orgId, t.id),
    index().on(t.orgId, t.aliasOf),
    // An alias points into its own workspace only.
    foreignKey({ columns: [t.orgId, t.aliasOf], foreignColumns: [t.orgId, t.id] }).onDelete("cascade"),
  ],
);
