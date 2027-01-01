/**
 * "Add several" (ADR 0408 §7): many accounts of one kind from a CSV file and the certificates it names, on the web alone.
 * The files go from the person's computer to the server: nothing here reads one, so no value of theirs is in a page, in a
 * cache or in what is said of a row.
 */
import { APP_ACCOUNTS_FILE_BYTES, APP_ACCOUNTS_SENT_BYTES } from "@agenteschat/adapters/app-guards";
import { useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useEffect, useRef, useState } from "react";
import { useApi } from "../api/context";
import { ApiError } from "../api/http";
import type {
  ManagedWorkspaceApp,
  WorkspaceAppAccount,
  WorkspaceAppPause,
  WorkspaceAppSeveralLine,
  WorkspaceAppSeveralRefusal,
} from "../api/types";
import { reachChanged } from "../api/workspace-app-requests";
import { errorText } from "./errors";
import { checkText, fieldLabel } from "./workspace-app-accounts";
import { appStandingLine } from "./workspace-app-states";

/**
 * The empty file: its first line alone, as a spreadsheet of the person's language opens it in columns. Where a comma is
 * the decimal mark, a spreadsheet takes a semicolon between two columns. The mark at its start says that it is UTF-8.
 */
export function emptyCsv(columns: readonly string[], locale: string) {
  const comma = new Intl.NumberFormat(locale).formatToParts(1.5).find(({ type }) => type === "decimal")?.value === ",";
  const cell = (text: string) => (/[",;\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
  return `\uFEFF${columns.map(cell).join(comma ? ";" : ",")}\r\n`;
}

/** A line of the file. */
export interface SeveralRow {
  row: number;
  /** The app's name for it. Empty: the line has none. */
  key: string;
}
/** One that wasn't connected. */
export interface SeveralFailed extends SeveralRow {
  why: string;
  /** What the app's check or its service answered, in its own words. */
  said: string | null;
}
/** How it goes so far. */
export interface SeveralSoFar {
  /** Null: the server is reading the file. */
  total: number | null;
  connected: number;
  /** Kept without the app's own check, which doesn't run now. */
  unchecked: number;
  /** The app had them, and they were left as they were. */
  had: SeveralRow[];
  failed: SeveralFailed[];
  /** It ended before them. Whoever stops it by hand isn't told which. */
  left: SeveralRow[];
  /** Certificates that no line names. */
  unnamed: number;
}
const NOTHING: SeveralSoFar = { total: null, connected: 0, unchecked: 0, had: [], failed: [], left: [], unnamed: 0 };

const refusalText = (t: TFunction, { code, params }: WorkspaceAppSeveralRefusal) =>
  errorText(t, new ApiError(400, code, code, params));

const NOT_ACTING = ["workspace_app.paused", "workspace_app.archived", "workspace_app.held", "org.paused"];
/** Why the app takes no accounts from a file, as its page says it, and what a person can do. */
const waitsText = (t: TFunction, why: string) =>
  t("common.joinSentences", { a: why, b: t("workspaceApps.accounts.several.waits") });
/** Why the app is Paused, by the reason a refusal carries, which names nobody. */
function pausedText(t: TFunction, { code, params }: WorkspaceAppSeveralRefusal): string | null {
  const reason = params?.reason as WorkspaceAppPause | undefined;
  if (code !== "workspace_app.paused" || !reason) return null;
  const app: Parameters<typeof appStandingLine>[1] = {
    standing: { state: "paused", reason, reasons: [reason], resumable: false, by: null },
    owner: null,
  };
  return appStandingLine(t, app, { workspace: "", locale: "" });
}
/** Why a file was refused, or ended before its last line. */
function stoppedText(t: TFunction, refusal: WorkspaceAppSeveralRefusal): string {
  if (!NOT_ACTING.includes(refusal.code)) return refusalText(t, refusal);
  return waitsText(t, pausedText(t, refusal) ?? refusalText(t, refusal));
}

/** Why several can't be added now, before a file is picked. Null: they can. */
export const severalWaits = (
  t: TFunction,
  app: Pick<ManagedWorkspaceApp, "standing" | "owner">,
  at: { workspace: string; locale: string },
): string | null =>
  app.standing.state === "live"
    ? null
    : waitsText(t, appStandingLine(t, app, at) ?? t("workspaceApps.refusals.paused"));

/** Why a line wasn't connected, over the field it is said of. */
function failedOf(
  t: TFunction,
  { row, key, refusal, check }: Extract<WorkspaceAppSeveralLine, { kind: "failed" }>,
  labels: ReadonlyMap<string, string>,
): SeveralFailed {
  if (!refusal)
    return { row, key, why: check ? checkText(t, check) : t("common.unknownError"), said: check?.said ?? null };
  const label = labels.get(String(refusal.params?.field ?? ""));
  return { row, key, why: `${label ? `${label}: ` : ""}${refusalText(t, refusal)}`, said: null };
}

/** An answer that never began, by the same words as one that stopped. */
const refusedText = (t: TFunction, error: unknown) =>
  error instanceof ApiError && NOT_ACTING.includes(error.code)
    ? stoppedText(t, { code: error.code, params: error.params as WorkspaceAppSeveralRefusal["params"] })
    : errorText(t, error);

/** A person's hand on it: the files they picked, how it goes, and why it stopped where it did. */
export function useAddSeveral(t: TFunction, orgId: string, app: string, account: WorkspaceAppAccount) {
  const api = useApi();
  const qc = useQueryClient();
  const [csv, setCsv] = useState<File | null>(null);
  const [certificates, setCertificates] = useState<File[]>([]);
  const [soFar, setSoFar] = useState<SeveralSoFar | null>(null);
  const [isGoing, setGoing] = useState(false);
  /** What is wrong with the files, or why it ended before they did. */
  const [stopped, setStopped] = useState<string | null>(null);
  const going = useRef<AbortController | null>(null);
  // Whoever leaves ends it.
  useEffect(() => () => going.current?.abort(), []);
  const fields = account.form?.fields ?? [];
  const labels = new Map(fields.map((field) => [field.name, fieldLabel(field)]));

  const start = async () => {
    if (!csv || going.current) return;
    setStopped(null);
    const sent = certificates.reduce((sum, { size }) => sum + size, csv.size);
    if (csv.size > APP_ACCOUNTS_FILE_BYTES || sent > APP_ACCOUNTS_SENT_BYTES) {
      const max = csv.size > APP_ACCOUNTS_FILE_BYTES ? APP_ACCOUNTS_FILE_BYTES : APP_ACCOUNTS_SENT_BYTES;
      setStopped(refusalText(t, { code: "workspace_app.accounts_file_too_large", params: { max } }));
      return;
    }
    const stop = new AbortController();
    going.current = stop;
    setGoing(true);
    setSoFar(NOTHING);
    let read = false;
    let over = false;
    const change = (how: (now: SeveralSoFar) => Partial<SeveralSoFar>) =>
      setSoFar((now) => ({ ...(now ?? NOTHING), ...how(now ?? NOTHING) }));
    const hear = (line: WorkspaceAppSeveralLine) => {
      if (stop.signal.aborted) return;
      if (line.kind === "read") {
        read = true;
        change(() => ({ total: line.total, unnamed: line.unnamed }));
      } else if (line.kind === "connected")
        change(({ connected, unchecked }) => ({
          connected: connected + 1,
          unchecked: unchecked + (line.unchecked ? 1 : 0),
        }));
      else if (line.kind === "had") change(({ had }) => ({ had: [...had, { row: line.row, key: line.key }] }));
      else if (line.kind === "left") change(({ left }) => ({ left: [...left, { row: line.row, key: line.key }] }));
      else if (line.kind === "failed") change(({ failed }) => ({ failed: [...failed, failedOf(t, line, labels)] }));
      else if (line.kind === "over") {
        over = true;
        if (line.stopped) setStopped(stoppedText(t, line.stopped));
      }
    };
    try {
      await api.workspaceApps.addAccounts(orgId, app, account.account, { csv, certificates }, hear, stop.signal);
      if (!over && !stop.signal.aborted) setStopped(t("errors.workspaceApps.accountsBrokeOff"));
    } catch (error) {
      if (!stop.signal.aborted) setStopped(read ? t("errors.workspaceApps.accountsBrokeOff") : refusedText(t, error));
    } finally {
      going.current = null;
      setGoing(false);
      // Refused before a line of it was tried: the files are there to be mended.
      if (!read) setSoFar(null);
      reachChanged(qc, orgId);
    }
  };

  const change = (what: () => void) => {
    setStopped(null);
    what();
  };
  return {
    /** The first line of the file, a column each. */
    columns: account.many?.columns ?? [],
    /** It asks for a certificate, whose files are picked beside the CSV file. */
    takesFiles: fields.some(({ kind }) => kind === "certificate"),
    csv,
    certificates,
    pickCsv: (file: File) => change(() => setCsv(file)),
    /** In place of the ones picked before. */
    pickCertificates: (files: File[]) => change(() => setCertificates(files)),
    /** Null: nothing was tried yet. */
    soFar,
    isGoing,
    stopped,
    start,
    stop: () => going.current?.abort(),
    /** Back to the files, which stay picked: the same file again goes on where this one stopped. */
    again: () => change(() => setSoFar(null)),
  };
}
export type AddingSeveral = ReturnType<typeof useAddSeveral>;
