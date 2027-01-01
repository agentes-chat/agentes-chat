/**
 * "Add several" (ADR 0408 §7): a person fills a collection of App accounts from a CSV file and the certificates it names.
 * Each row goes the way of one typed by hand, the app's own check included. The file is held in memory for as long as the
 * request that brought it, and kept nowhere: not in the file store, a job, a log or an error.
 */
import { setTimeout as sleep } from "node:timers/promises";
import {
  APP_ACCOUNT_FILES_AT_ONCE,
  APP_ACCOUNT_KEY_CHARS,
  APP_ACCOUNT_TRY_AGAIN_MS,
  APP_ACCOUNTS_SILENT,
  APP_ACCOUNTS_TOLD_MS,
  APP_ACCOUNTS_TRIED_AT_ONCE,
  mayStayEmpty,
} from "@agenteschat/adapters";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  TooManyError,
  UnavailableError,
  ValidationError,
} from "../../errors";
import { enqueueAppChanged } from "../database/changes";
import type { AppRef } from "../database/records";
import { reachChanged } from "../requests";
import { type DeclaredAccount, fieldsOf } from "./approved";
import {
  type AccountAsking,
  type AccountCheckFailed,
  type AccountFieldGiven,
  type AppAccountDeps,
  keepAccount,
  type TriedAccount,
  toConnect,
  tryAccount,
} from "./connect";
import { readSeveral, type SeveralRow } from "./several-csv";

/** A code of the errors the apps word, and what it is said with. Never a value of the file's. */
export interface SeveralRefusal {
  code: string;
  params?: Record<string, string | number>;
}
/** What becomes of a file as it is gone through, a line at a time. */
export type SeveralLine =
  /** It was read, and has so many accounts. `unnamed`: files chosen with it that none of them names. */
  | { kind: "read"; total: number; unnamed: number }
  | { kind: "connected"; row: number; key: string; unchecked: boolean }
  /** The collection has this key already, which stays as it was. */
  | { kind: "had"; row: number; key: string }
  | { kind: "failed"; row: number; key: string; refusal: SeveralRefusal | null; check: AccountCheckFailed | null }
  /** It ended before this one, which wasn't connected. */
  | { kind: "left"; row: number; key: string }
  /** Nothing more is tried. `stopped`: why, before the last of them; null at the end of the file. */
  | { kind: "over"; stopped: SeveralRefusal | null };

export interface SeveralGiven {
  csv: Uint8Array;
  certificates: readonly { name: string; content: Uint8Array }[];
}

const refusalOf = ({ code, params }: { code: string; params?: unknown }): SeveralRefusal => ({
  code,
  ...(params ? { params: params as SeveralRefusal["params"] } : {}),
});

const isRefusal = (error: unknown): error is ConflictError =>
  [ConflictError, ForbiddenError, NotFoundError, TooManyError, UnavailableError].some((one) => error instanceof one);

const fileKey = (name: string) => name.normalize("NFC").trim().toLowerCase();
/** What a row gives each field, or why it can't be tried. */
function givenOf(
  { fields, passwords }: SeveralRow,
  declared: DeclaredAccount,
  files: ReadonlyMap<string, Uint8Array>,
): Record<string, AccountFieldGiven> {
  return Object.fromEntries(
    fieldsOf(declared).map(([field, one]): [string, AccountFieldGiven] => {
      const cell = fields[field] ?? "";
      if (!cell.trim() && !mayStayEmpty(one))
        throw new ValidationError("Every field needs a value", "workspace_app.account_field_missing", { field });
      if (one.field !== "certificate") return [field, { value: cell }];
      const file = files.get(fileKey(cell));
      // The cell isn't said: where columns were mixed up, it is somebody's password.
      if (!file)
        throw new ValidationError("Its file wasn't chosen", "workspace_app.accounts_file_not_chosen", { field });
      return [field, { file, password: passwords[field] ?? "" }];
    }),
  );
}

type Tried =
  | { kind: "tried"; account: TriedAccount }
  | { kind: "check"; check: AccountCheckFailed; isSilent: boolean }
  | { kind: "error"; error: unknown };

/** Of the rows with one key, how many a line names. */
const ROWS_NAMED = 10;
/** The minutes a row waits for, at most, once its app may make no more calls in this one. */
const TURNS = 10;

/** An app that does nothing can't check a file's accounts, so it takes none: refused as it is sent, and row by row. */
const WHILE_IT_ACTS = { whileItActs: true } as const;

/** The workspaces whose file this server is going through. */
const going = new Set<string>();

export interface AddingSeveral {
  /**
   * Goes through a file. What is wrong with it as a whole is thrown before anything is tried. Several are tried at once,
   * and they are kept one after another in the file's order: whoever ends it, or a `signal` that does, leaves the first
   * ones connected and nothing half done.
   */
  connect(given: SeveralGiven, options?: { signal?: AbortSignal }): AsyncGenerator<SeveralLine, void, void>;
  /** Lets go of its place, for the next file. */
  end(): void;
}

/**
 * A place for a file of someone who may add accounts to the collection, before any of it is read into memory. One at a time
 * for a workspace: two of the same file would try every account twice.
 */
export async function beginSeveral(
  deps: AppAccountDeps,
  asking: AccountAsking,
  account: string,
): Promise<AddingSeveral> {
  const { orgId } = asking;
  const { reader, declared } = await toConnect(deps.db, asking, account, null, { key: null, ...WHILE_IT_ACTS });
  if (going.has(orgId))
    throw new ConflictError("Another file's accounts are being added", "workspace_app.accounts_adding");
  if (going.size >= APP_ACCOUNT_FILES_AT_ONCE)
    throw new TooManyError("The server is adding other accounts", "workspace_app.accounts_busy");
  going.add(orgId);
  const app = { id: reader.app.id, orgId };
  return {
    connect({ csv, certificates }, { signal } = {}) {
      const rows = readSeveral(csv, declared);
      const files = new Map<string, Uint8Array>();
      for (const { name, content } of certificates) {
        if (files.has(fileKey(name)))
          throw new ValidationError("Two files have the same name", "workspace_app.accounts_file_twice", {
            file: name,
          });
        files.set(fileKey(name), content);
      }
      return through(deps, { ...asking, app: app.id }, app, account, { rows, files, declared }, signal);
    },
    end: () => void going.delete(orgId),
  };
}

async function* through(
  deps: AppAccountDeps,
  asking: AccountAsking,
  app: AppRef,
  account: string,
  { rows, files, declared }: { rows: SeveralRow[]; files: Map<string, Uint8Array>; declared: DeclaredAccount },
  ended: AbortSignal | undefined,
): AsyncGenerator<SeveralLine, void, void> {
  const over = new AbortController();
  const signal = ended ? AbortSignal.any([ended, over.signal]) : over.signal;
  const places = new Map<string, number[]>();
  for (const { key, row } of rows) places.set(key, [...(places.get(key) ?? []), row]);

  const tryOne = async (one: SeveralRow): Promise<Tried> => {
    try {
      return await attempts(one);
    } catch (error) {
      return { kind: "error", error };
    }
  };
  /** Throws why the collection takes this one no more. */
  const takes = ({ key }: SeveralRow) => toConnect(deps.db, asking, account, null, { key, ...WHILE_IT_ACTS });
  /** What a row gives. One that can't be tried is no failure where the collection has its key: it stays as it was. */
  const read = async (one: SeveralRow) => {
    try {
      const same = places.get(one.key) ?? [];
      // Which of them is meant is anybody's guess.
      if (one.key && same.length > 1)
        throw new ValidationError("The file has this key more than once", "workspace_app.accounts_row_twice", {
          rows: same.length > ROWS_NAMED ? `${same.slice(0, ROWS_NAMED).join(", ")}…` : same.join(", "),
        });
      if (one.isWide) throw new ValidationError("It has a cell too many", "workspace_app.accounts_row_wide");
      return { key: one.key, over: null, fields: givenOf(one, declared, files) };
    } catch (error) {
      await takes(one);
      throw error;
    }
  };
  const attempts = async (one: SeveralRow): Promise<Tried> => {
    const given = await read(one);
    const again = [...APP_ACCOUNT_TRY_AGAIN_MS];
    let turns = 0;
    while (true) {
      const tried = await tryAccount(deps, asking, account, given, { signal, hidesPlain: true, ...WHILE_IT_ACTS });
      if ("holds" in tried) throw new Error("the account is held by the app by now");
      if (!("why" in tried)) return { kind: "tried", account: tried };
      const { unanswered, ...check } = tried;
      // Its check may have been cut off with the app, which is no fault of the account's.
      if (unanswered) await takes(one);
      const wait = unanswered?.wait ?? null;
      // The app's calls of this minute are used up, by these checks among others: the row has its turn in the next one.
      const ms = wait ? (turns++ < TURNS ? wait * 1000 : undefined) : wait === 0 ? again.shift() : undefined;
      if (ms === undefined || signal.aborted) return { kind: "check", check, isSilent: unanswered !== undefined };
      await sleep(ms, undefined, { signal }).catch(() => {});
    }
  };

  let toldAt = Date.now();
  let isUntold = false;
  const names = new Set(
    rows.flatMap(({ fields }) =>
      fieldsOf(declared).flatMap(([name, { field }]) => (field === "certificate" ? fileKey(fields[name] ?? "") : [])),
    ),
  );
  yield { kind: "read", total: rows.length, unnamed: [...files.keys()].filter((name) => !names.has(name)).length };

  const trying: Promise<Tried>[] = [];
  const nameOf = ({ row, key }: SeveralRow) => ({ row, key: key.slice(0, APP_ACCOUNT_KEY_CHARS) });
  /** It ends before the `nth` row, which is said of each that is left. */
  function* endsAt(nth: number, stopped: SeveralRefusal): Generator<SeveralLine, void, void> {
    for (const one of rows.slice(nth)) yield { kind: "left", ...nameOf(one) };
    yield { kind: "over", stopped };
  }
  try {
    let next = 0;
    let silent = 0;
    for (const [nth, one] of rows.entries()) {
      while (trying.length < APP_ACCOUNTS_TRIED_AT_ONCE && next < rows.length)
        trying.push(tryOne(rows[next++] as SeveralRow));
      const its = nameOf(one);
      let tried = (await trying.shift()) as Tried;
      if (signal.aborted) return;
      if (tried.kind === "tried") {
        const isTold = Date.now() - toldAt >= APP_ACCOUNTS_TOLD_MS;
        try {
          await keepAccount(deps, tried.account, { tells: isTold });
          isUntold = !isTold;
          if (isTold) {
            await reachChanged(deps, asking.orgId, app.id);
            toldAt = Date.now();
          }
          silent = 0;
          yield { kind: "connected", ...its, unchecked: tried.account.isUnchecked };
          continue;
        } catch (error) {
          tried = { kind: "error", error };
        }
      }
      if (tried.kind === "check") {
        const { check, isSilent } = tried;
        yield { kind: "failed", ...its, refusal: null, check };
        silent = isSilent ? silent + 1 : 0;
        // The service answers nobody: the rest would wait as long each, and come to the same.
        if (silent < APP_ACCOUNTS_SILENT) continue;
        return yield* endsAt(nth + 1, { code: "workspace_app.accounts_no_answer" });
      }
      const { error } = tried as Extract<Tried, { kind: "error" }>;
      if (error instanceof ConflictError && error.code === "workspace_app.account_key_taken")
        yield { kind: "had", ...its };
      else if (error instanceof ValidationError)
        yield { kind: "failed", ...its, refusal: refusalOf(error), check: null };
      // Of the app or the person, and so of every row after it too. What nobody worded is the server's own to look at.
      else if (isRefusal(error)) return yield* endsAt(nth, refusalOf(error));
      else throw error;
    }
    yield { kind: "over", stopped: null };
  } finally {
    over.abort();
    await Promise.all(trying);
    if (isUntold) {
      await enqueueAppChanged(deps.db, app, { state: true });
      await reachChanged(deps, asking.orgId, app.id);
    }
  }
}
