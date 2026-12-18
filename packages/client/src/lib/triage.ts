import type { TFunction } from "i18next";
import { useRef, useState } from "react";
import { errorText } from "./errors";
import { type Forum, type ForumPatch, needsConfirmation, statuses } from "./forum";

type Row = Forum["posts"][number];
type Change = Pick<ForumPatch, "status" | "assigneeId">;
export function canChangeStatus({ p }: Row) {
  return !p.resolvePending && !(p.externalId && p.status === "resolved");
}
export function targets(rows: Row[], data: Change) {
  return rows.filter(({ p }) => (data.status ? p.status !== data.status : p.assigneeId !== data.assigneeId));
}
export async function applyTriage(rows: Row[], data: Change, patch: Forum["patchRow"]) {
  const failures: { row: Row; error: unknown }[] = [];
  // Serialize writes through the normal endpoint, keeping each permission check and webhook.
  for (const row of rows) {
    try {
      await patch(row.m.id, data);
    } catch (error) {
      failures.push({ row, error });
    }
  }
  return failures;
}
export function useTriage(t: TFunction, f: Forum, rows: Row[]) {
  const [picked, setPicked] = useState<string[]>([]);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const selection = new Set(picked);
  const selected = rows.filter((r) => selection.has(r.m.id));
  // Do not silently reselect old rows after a filter or channel change.
  if (!busy && selected.length !== picked.length) setPicked(selected.map((r) => r.m.id));
  const pick = (ids: string[]) => {
    if (!running.current) {
      setPicked(ids);
      setFailure("");
    }
  };
  const toggle = (id: string) =>
    pick(selected.some((r) => r.m.id === id) ? picked.filter((x) => x !== id) : [...selected.map((r) => r.m.id), id]);
  const snapshot = (items: Row[]) =>
    JSON.stringify(items.map(({ m, p }) => [m.id, p.status, p.title, p.externalId, p.externalUrl]));
  const [review, setReview] = useState<{
    ids: string[];
    snapshot: string;
    data: Change;
    bulk: boolean;
    description: string;
  } | null>(null);
  const run = async (items: Row[], data: Change, bulk: boolean) => {
    if (running.current || f.patch.isPending || !items.length) return;
    running.current = true;
    setBusy(true);
    setFailure("");
    setReview(null);
    try {
      const failed = await applyTriage(items, data, f.patchRow);
      if (bulk) setPicked(failed.map((x) => x.row.m.id));
      if (failed.length)
        setFailure(
          t("wiki.bulk.failed", {
            count: failed.length,
            titles: failed
              .map((x) => x.row.p.title)
              .slice(0, 3)
              .join(", "),
            reason: errorText(t, failed[0]?.error),
          }),
        );
    } finally {
      f.refreshBoard();
      running.current = false;
      setBusy(false);
    }
  };
  const change = (data: Change, row?: Row) => {
    const items = targets(row ? [row] : selected, data);
    const external = items.filter((r) => !r.m.meta?.alert && needsConfirmation(r.p, data));
    if (external.length) {
      setReview({
        snapshot: snapshot(items),
        ids: items.map((r) => r.m.id),
        data,
        bulk: !row,
        description:
          t("drive.selected", { count: items.length }) +
          " · " +
          t("forum.resolve") +
          " (" +
          external.length +
          ")\n" +
          external.map((r) => r.p.title).join("\n"),
      });
    } else void run(items, data, !row);
  };
  const reviewed = review ? rows.filter((r) => review.ids.includes(r.m.id)) : [];
  const confirm = () => {
    if (review && snapshot(reviewed) === review.snapshot && reviewed.every(canChangeStatus))
      void run(reviewed, review.data, review.bulk);
  };
  const locked = busy || f.patch.isPending;
  return {
    selected,
    locked,
    failure,
    review,
    cancel: () => setReview(null),
    confirm,
    invalid:
      !!review &&
      (snapshot(reviewed) !== review.snapshot ||
        reviewed.some((r) => !canChangeStatus(r) || r.p.status === "resolved")),
    all: () => pick(rows.map((r) => r.m.id)),
    clear: () => pick([]),
    total: rows.length,
    toggle,
    controls: (row?: Row) => {
      const items = row ? [row] : selected;
      const person = f.roster.find((x) => x.id === row?.p.assigneeId);
      return [
        {
          key: "status" as const,
          label: t("forum.status"),
          current: row ? t(`forum.${row.p.status}`) : t("forum.status"),
          value: row?.p.status,
          disabled: locked || !items.every(canChangeStatus),
          options: statuses.map((value) => ({
            value,
            label: t(`forum.${value}`),
            run: () => change({ status: value }, row),
          })),
        },
        {
          key: "assignee" as const,
          label: t("forum.assignee"),
          current: row ? (person?.name ?? t("forum.unassigned")) : t("forum.assignee"),
          value: row ? (row.p.assigneeId ?? "") : undefined,
          disabled: locked,
          options: [
            { value: "", label: t("forum.unassigned") },
            ...f.roster.filter((x) => x.type === "person").map((x) => ({ value: x.id, label: x.name })),
          ].map((o) => ({ ...o, run: () => change({ assigneeId: o.value || null }, row) })),
        },
      ];
    },
  };
}
export type Triage = ReturnType<typeof useTriage>;
export type TriageRow = Row;
