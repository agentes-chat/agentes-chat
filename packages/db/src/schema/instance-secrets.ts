import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";

/**
 * Secrets of the whole installation, sealed like provider keys (ADR 0007), that its owner adds in Settings: the
 * TypeSafe key for Jev (ADR 0073), the GIPHY key for GIFs (ADR 0091), the speech provider's key (ADR 0100) and the
 * GitHub App made from Settings (ADR 0156; its `key_hint` is the app's public slug). Not a tenant's, so no `org_id`.
 * They travel with backups and open only with the same `AGENTES_SECRET`.
 */
/**
 * Where Jev's key is used (ADR 0073 §11), beside the sealed key: nothing here is secret. Absent (a key saved before):
 * TypeSafe's own API, or OpenRouter's for an `sk-or-` key.
 */
export interface StoredJevTarget {
  /** Who serves the decisions: the preset the owner picked, or `other` for an address they typed. */
  provider: "typesafe" | "openrouter" | "opencode" | "opencode-go" | "commandcode" | "cloudflare" | "other";
  /** The API's base as its model list gives it (`…/v1`), or Cloudflare's `…/accounts/<id>/ai`. Null: the preset's. */
  baseURL: string | null;
  /** The decision model for text. Null: Jev's default on TypeSafe and OpenRouter. */
  model: string | null;
  /** The model for images and boxes. Null: that provider's default on TypeSafe and OpenRouter, none elsewhere. */
  visionModel: string | null;
  /** US$ per million input tokens, when the provider reports no cost. Null: the listed price, else unpriced. */
  inputPrice: number | null;
}

export const instanceSecrets = pgTable(
  "instance_secrets",
  {
    name: text().primaryKey(),
    ciphertext: text().notNull(),
    wrappedDataKey: text().notNull(),
    kekId: text().notNull(),
    /** Its last 4 characters (the GitHub App's slug): the only part ever shown. */
    keyHint: text().notNull(),
    /** What isn't secret about the key: for `typesafe`, where Jev is called (ADR 0073 §11). */
    options: jsonb().$type<{ jev?: StoredJevTarget }>(),
    updatedBy: text().references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("instance_secrets_name", sql`${t.name} in ('typesafe', 'giphy', 'speech', 'github_app')`)],
);
