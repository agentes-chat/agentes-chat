import type postgres from "postgres";

/** A text runs this often in the process before its plan is kept: one-off texts would only fill the connections. */
const OFTEN = 20;
/** At most so many texts are kept, each by every connection that ran it: its plan stays in that session's memory. */
const MOST = 200;
/** Texts counted at once. Lists of ids make many (`in ($1, $2, …)`), most of them seen once. */
const COUNTED = 5_000;

/**
 * A range on a value of the call's (`created_at > $3`). A plan for any values can't know how many rows it holds, and takes
 * a few: over a busy channel's month it read and sorted 23,000 messages for the newest 20, which the plan for the value
 * walks an index for (20 ms, not 1). Postgres's own estimate of that plan is the cheaper one, so it would be taken.
 */
const RANGE = /(?<![-<>@#])[<>]=?\s*\(?\s*\$\d/;

/** Whether a statement comes often enough to be planned once a connection, by how often its text ran here. */
export function oftenRun({ often = OFTEN, most = MOST, counted = COUNTED } = {}) {
  const kept = new Set<string>();
  const runs = new Map<string, number>();
  return (text: string): boolean => {
    if (kept.has(text)) return true;
    if (kept.size >= most || RANGE.test(text)) return false;
    const n = (runs.get(text) ?? 0) + 1;
    if (n < often) {
      if (runs.size >= counted) runs.clear();
      runs.set(text, n);
      return false;
    }
    runs.delete(text);
    kept.add(text);
    return true;
  };
}

/**
 * Drizzle sends each statement unnamed, so Postgres plans it anew at every call. With `messages` in partitions that takes
 * many times longer than running it: a conversation's page took 17 ms to plan and under 1 to read. The statements that
 * come often go named instead, which postgres.js keeps for each connection, and Postgres reuses their plan where one
 * for any values costs no more than one for these. Those inside a transaction go as before: they run on its own handle.
 *
 * postgres.js writes more statements behind a named one on its connection, where an unnamed one with parameters has the
 * connection to itself. They would wait for a slow one with other connections free, and its retry of a plan Postgres
 * refuses (a column's type changed) loses track of them, so that connection never answers again. An `onexecute` (not in
 * its types) that answers false keeps the connection to one statement; `begin` brings its own, which stays. Its
 * `max_pipeline: 0` is no way: `begin`'s would never be called.
 */
export function planOnce(client: postgres.Sql) {
  const often = oftenRun();
  const unsafe = client.unsafe.bind(client);
  client.unsafe = ((text, args, options) => {
    const prepare = options?.prepare || often(text);
    return unsafe(text, args, { ...(prepare && { onexecute: () => false }), ...options, prepare } as typeof options);
  }) as typeof client.unsafe;
}
