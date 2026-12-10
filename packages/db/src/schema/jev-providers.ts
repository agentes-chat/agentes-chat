import { sql } from "drizzle-orm";
import { boolean, check, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";

/**
 * A third-party provider that speaks TypeSafe's `/v1/systemone` protocol (ADR 0295), added by the installation's
 * owner in Settings: its address, the model it answers with and, when it wants one, its key sealed like every other
 * secret (ADR 0007). Laya's own `laya-serve` is one of these; so is any other server that speaks the protocol.
 *
 * The installation's own, so no `org_id`: every workspace on the server is decided by it. One row per provider, and
 * one of them is the one Jev is called on (`active`); the others are kept for when it is swapped.
 */
export const jevProviders = pgTable(
  "jev_providers",
  {
    /** Its name in Settings: "Laya (local)", "LiteLLM". */
    name: text().primaryKey(),
    /** Where it is: `http://host:port` (no trailing slash). */
    baseUrl: text().notNull(),
    /** The model it answers with, sent as the request's `model`. */
    model: text().notNull(),
    /** Its key, sealed like a provider key (ADR 0007). Null: the provider wants no key. */
    ciphertext: text(),
    wrappedDataKey: text(),
    kekId: text(),
    /** Its key's last 4 characters; the only part ever shown. */
    keyHint: text(),
    /** Whether Jev is called on this one. One at a time. */
    active: boolean().notNull().default(false),
    updatedBy: text().references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // A provider with a key has all three parts of it, and one without has none.
    check(
      "jev_providers_sealed_key",
      sql`(${t.ciphertext} is null and ${t.wrappedDataKey} is null and ${t.kekId} is null and ${t.keyHint} is null)
         or (${t.ciphertext} is not null and ${t.wrappedDataKey} is not null and ${t.kekId} is not null and ${t.keyHint} is not null)`,
    ),
    // Its address is an http or https URL, without a path (the protocol's own path is appended).
    check("jev_providers_base_url", sql`${t.baseUrl} ~ '^https?://[^/]+(/.*)?$'`),
  ],
);
