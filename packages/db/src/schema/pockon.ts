import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { appGrants } from "./apps";
import { users } from "./auth";
import { organizations } from "./tenancy";

/**
 * A person's Pockon (a pocket gadget) connected to a workspace (ADR 0341): where its events go. The connection itself
 * is the AI app grant (ADR 0119) the person allowed, so ending that ends this.
 */
export const pockonLinks = pgTable(
  "pockon_links",
  {
    grantId: uuid()
      .primaryKey()
      .references(() => appGrants.id, { onDelete: "cascade" }),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Where its events are POSTed (Standard Webhooks signature). */
    eventsUrl: text().notNull(),
    /** The signing secret Pockon gave, sealed with the workspace's key. */
    secretCiphertext: text().notNull(),
    secretWrappedDataKey: text().notNull(),
    secretKekId: text().notNull(),
    /** Since when each agent (id) calls the person here while they are away, as they asked it (`call_me_on_pockon`). */
    reach: jsonb().$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.userId)],
);
