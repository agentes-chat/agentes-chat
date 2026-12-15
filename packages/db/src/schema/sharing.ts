import { foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { agentRuns } from "./runtime";

const scope = () => ({ orgId: uuid().notNull(), agentId: uuid().notNull() });
export const sharingPolicies = pgTable(
  "sharing_policies",
  {
    ...scope(),
    revision: integer().notNull().default(0),
    policy: jsonb(),
    overrides: jsonb(),
    limit: jsonb("admin_limit"),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.agentId] }),
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
  ],
);

// Parallel constraint for the final text only. The original run and its traces stay owner-only.
export const sharingSources = pgTable("sharing_sources", {
  ...scope(),
  runId: uuid()
    .primaryKey()
    .references(() => agentRuns.id, { onDelete: "cascade" }),
  readers: text().array().notNull(),
  sources: jsonb().$type<string[]>().notNull(),
  revision: integer().notNull(),
});
export const sharingDecisions = pgTable(
  "sharing_decisions",
  {
    ...scope(),
    id: uuid().primaryKey().defaultRandom(),
    runId: uuid()
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    ownerId: text().notNull(),
    channelId: uuid().notNull(),
    threadId: uuid(),
    revision: integer().notNull(),
    readers: text().array().notNull(),
    content: text(),
    digest: text().notNull(),
    status: text().notNull(),
    messageId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    decidedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index("sharing_pending").on(t.orgId, t.ownerId, t.status), index("sharing_by_run").on(t.runId)],
);
