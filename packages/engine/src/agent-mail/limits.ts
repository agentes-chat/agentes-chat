import { and, type Executor, eq, gte, inArray, rowsOf, type SQL, schema, sql } from "@agenteschat/db";
import { utcDayStart } from "../format";

const { agentMailItems } = schema;

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** Emails a UTC day, sent and answered (ADR 0333). A place opens again at 00:00 UTC. */
export const MAIL_LIMITS = {
  sentByAgent: 100,
  sentByWorkspace: 500,
  /** People written to who never wrote first. */
  newPeopleByAgent: 20,
  newPeopleByWorkspace: 50,
  outsiderRunsByAgent: 50,
  outsiderRunsByWorkspace: 200,
  runsByOutsider: 20,
} as const;

/**
 * Answers in one conversation with no person's yes among them. Past these an answer waits for a person: two programs
 * that answer each other would otherwise go on until the day's limit.
 */
const PACE = [
  { answers: 3, ms: 10 * MINUTE_MS },
  { answers: 10, ms: DAY_MS },
] as const;

/** Sends and arrivals of one workspace take turns, so limits count what the other one did. Held until the commit. */
export const lockWorkspaceMail = (tx: Executor, orgId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`agent-mail:${orgId}`}))`);

/** Everyone an outgoing email went to. */
export const recipientsSql = sql`(${agentMailItems.toAddresses} || ${agentMailItems.ccAddresses} || ${agentMailItems.bccAddresses})`;

const textArray = (values: readonly string[]) =>
  sql`array[${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )}]::text[]`;

/** Emails that left or are leaving. */
const OUTGOING = sql`${agentMailItems.direction} = 'out' and ${agentMailItems.state} <> 'failed'`;

const count = async (db: Executor, where: SQL | undefined) => {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(agentMailItems).where(where);
  return row?.n ?? 0;
};

/** Of `addresses`, who neither got an email from there before (`before`: that time, else ever) nor wrote to it. */
async function neverMet(db: Executor, scope: SQL, addresses: SQL, before?: Date): Promise<number> {
  const rows = await db.execute(sql`select count(*)::int as n from (${addresses}) p(address)
    where not exists (select 1 from ${agentMailItems} where ${scope} and ${OUTGOING}
        and ${before ? sql`${agentMailItems.at} < ${before.toISOString()}::timestamptz` : sql`true`}
        and p.address = any(${recipientsSql}))
      and not exists (select 1 from ${agentMailItems} where ${scope} and ${agentMailItems.direction} = 'in'
        and ${agentMailItems.verified} and ${agentMailItems.fromAddress} = p.address)`);
  return rowsOf<{ n: number }>(rows)[0]?.n ?? 0;
}

/**
 * The daily limit one more email to `recipients` would pass, in words for the agent; null: it may go. Under
 * `lockWorkspaceMail`, or another send may take the same place.
 */
export async function sendLimitReached(
  db: Executor,
  { orgId, agentId }: { orgId: string; agentId: string },
  recipients: string[],
  now: Date,
): Promise<string | null> {
  const today = utcDayStart(now);
  for (const { scope, whose, sent, people } of [
    {
      scope: and(eq(agentMailItems.orgId, orgId), eq(agentMailItems.agentId, agentId)) as SQL,
      whose: "from this address",
      sent: MAIL_LIMITS.sentByAgent,
      people: MAIL_LIMITS.newPeopleByAgent,
    },
    {
      scope: eq(agentMailItems.orgId, orgId),
      whose: "from all agents here together",
      sent: MAIL_LIMITS.sentByWorkspace,
      people: MAIL_LIMITS.newPeopleByWorkspace,
    },
  ]) {
    const todays = and(scope, OUTGOING, gte(agentMailItems.at, today));
    if ((await count(db, todays)) >= sent)
      return `The limit of ${sent} emails a day ${whose} is reached. It opens again at 00:00 UTC.`;
    const fresh = await neverMet(db, scope, sql`select distinct unnest(${textArray(recipients)})`);
    if (fresh === 0) continue;
    const met = await neverMet(
      db,
      scope,
      sql`select distinct unnest(${recipientsSql}) from ${agentMailItems} where ${todays}`,
      today,
    );
    if (met + fresh > people)
      return `The limit of ${people} people a day written to for the first time ${whose} is reached. It opens again at 00:00 UTC.`;
  }
  return null;
}

/** Whether an outside sender's email may still start a run today. Under `lockWorkspaceMail`. */
export async function outsiderRunLeft(
  db: Executor,
  { orgId, agentId, from }: { orgId: string; agentId: string; from: string },
  now: Date,
): Promise<boolean> {
  const [n] = await db
    .select({
      workspace: sql<number>`count(*)::int`,
      agent: sql<number>`count(*) filter (where ${agentMailItems.agentId} = ${agentId})::int`,
      sender: sql<number>`count(*) filter (where ${agentMailItems.agentId} = ${agentId}
        and ${agentMailItems.fromAddress} = ${from})::int`,
    })
    .from(agentMailItems)
    .where(
      and(
        eq(agentMailItems.orgId, orgId),
        eq(agentMailItems.direction, "in"),
        gte(agentMailItems.at, utcDayStart(now)),
        sql`${agentMailItems.runId} is not null`,
        // A colleague's email spends nothing, but a forged one does.
        sql`not (${agentMailItems.verified} and ${agentMailItems.memberId} is not null)`,
      ),
    );
  return (
    !n ||
    (n.workspace < MAIL_LIMITS.outsiderRunsByWorkspace &&
      n.agent < MAIL_LIMITS.outsiderRunsByAgent &&
      n.sender < MAIL_LIMITS.runsByOutsider)
  );
}

/** Whether a conversation had as many answers as it may without a person: one a person approved starts it over. */
export async function answersTooFast(db: Executor, threadId: string, now: Date): Promise<boolean> {
  const [row] = await db
    .select({
      counts: sql<number[]>`json_build_array(${sql.join(
        PACE.map(
          ({ ms }) =>
            sql`count(*) filter (where ${agentMailItems.at} > ${new Date(now.getTime() - ms).toISOString()}::timestamptz)`,
        ),
        sql`, `,
      )})`,
    })
    .from(agentMailItems)
    .where(
      and(
        eq(agentMailItems.threadId, threadId),
        OUTGOING,
        sql`${agentMailItems.at} > coalesce((select max(a.at) from ${agentMailItems} a
          where a.thread_id = ${threadId} and a.approval_id is not null and a.state <> 'failed'), '-infinity')`,
      ),
    );
  return PACE.some(({ answers }, i) => (row?.counts[i] ?? 0) >= answers);
}

// ── Bounces and complaints ────────────────────────────────────────────────────

/**
 * MillionSend's own rule for a sender's health (its `packages/core/src/deliverability.ts`), kept here per workspace:
 * all of them send through one account there, and one workspace's bounces would stop everybody's email.
 */
const WARN = { days: 7, bounce: 0.04, bounces: 0, complaint: 0.0005, complaints: 2 };
const PAUSE = { days: 2, bounce: 0.05, bounces: 10, complaint: 0.001, complaints: 3 };
const MIN_VOLUME = 100;
/** Their mailbox providers never report a complaint (`mailbox-providers.ts` there), so they'd only hide the rate. */
const NO_COMPLAINT_FEEDBACK = [
  "gmail.com",
  "googlemail.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "t-online.de",
  "magenta.de",
];

/** `reason` of an email that came back for a passing cause (a full mailbox): it isn't held against the sender. */
export const SOFT_BOUNCE = "soft_bounce";

export interface EmailHealth {
  status: "ok" | "warning" | "paused";
  /** What it is about; null while all is well. The rest is this metric's, zero for null. */
  metric: "bounce" | "complaint" | null;
  rate: number;
  limit: number;
  /** Emails the rate is over. */
  sent: number;
  /** When sending comes back if nothing else bounces or is reported meanwhile; null unless paused. */
  resumesAt: Date | null;
}

type Tally = { sent: number; bounced: number; reportable: number; complained: number };

const HEALTHY: EmailHealth = { status: "ok", metric: null, rate: 0, limit: 0, sent: 0, resumesAt: null };

/** The metric past a tier's line over `tally`, bounces first. */
function past(
  tier: typeof WARN,
  tally: Tally,
): (Pick<EmailHealth, "rate" | "limit" | "sent"> & { metric: "bounce" | "complaint" }) | null {
  const { sent, bounced, reportable, complained } = tally;
  if (sent >= MIN_VOLUME && bounced >= tier.bounces && bounced / sent >= tier.bounce)
    return { metric: "bounce", rate: bounced / sent, limit: tier.bounce, sent };
  if (reportable >= MIN_VOLUME && complained >= tier.complaints && complained / reportable >= tier.complaint)
    return { metric: "complaint", rate: complained / reportable, limit: tier.complaint, sent: reportable };
  return null;
}

/**
 * How a workspace's emails fare: bounces and complaints over what it sent, each on the UTC day its email left.
 * `paused` refuses every send of all its agents and nothing else. Computed each time, so it ends by itself.
 */
export async function emailHealth(db: Executor, orgId: string, now = new Date()): Promise<EmailHealth> {
  const today = utcDayStart(now).getTime();
  const reports = sql`(${agentMailItems.state} = 'complained' or cardinality(${recipientsSql}) = 0
    or exists (select 1 from unnest(${recipientsSql}) r(address)
      where split_part(r.address, '@', 2) <> all(${textArray(NO_COMPLAINT_FEEDBACK)})))`;
  const day = sql<string>`to_char(${agentMailItems.at} at time zone 'UTC', 'YYYY-MM-DD')`;
  const rows = await db
    .select({
      day,
      sent: sql<number>`count(*)::int`,
      bounced: sql<number>`count(*) filter (where ${agentMailItems.state} = 'bounced'
        and ${agentMailItems.reason} is distinct from ${SOFT_BOUNCE})::int`,
      reportable: sql<number>`count(*) filter (where ${reports})::int`,
      complained: sql<number>`count(*) filter (where ${agentMailItems.state} = 'complained')::int`,
    })
    .from(agentMailItems)
    .where(
      and(
        eq(agentMailItems.orgId, orgId),
        eq(agentMailItems.direction, "out"),
        gte(agentMailItems.at, new Date(today - (WARN.days - 1) * DAY_MS)),
        inArray(agentMailItems.state, ["sent", "delivered", "bounced", "complained"]),
      ),
    )
    // The column's place: the time zone's words are parameters, and Postgres takes two of them for two expressions.
    .groupBy(sql`1`);
  /** What left on the days from `daysAgo` ago on. */
  const since = (daysAgo: number): Tally => {
    const from = new Date(today - daysAgo * DAY_MS).toISOString().slice(0, 10);
    const sum: Tally = { sent: 0, bounced: 0, reportable: 0, complained: 0 };
    for (const r of rows) if (r.day >= from) for (const k of Object.keys(sum) as (keyof Tally)[]) sum[k] += r[k];
    return sum;
  };
  const paused = past(PAUSE, since(PAUSE.days - 1));
  if (paused) {
    // Tomorrow the window holds today's emails alone, the day after none of these.
    const daysLeft = past(PAUSE, since(0)) ? PAUSE.days : PAUSE.days - 1;
    return { status: "paused", ...paused, resumesAt: new Date(today + daysLeft * DAY_MS) };
  }
  const warning = past(WARN, since(WARN.days - 1));
  return warning ? { status: "warning", ...warning, resumesAt: null } : HEALTHY;
}
