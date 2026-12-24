import { type CodingTask, codingAppLabel, linesOf, type Stretch, sessionPlace, stretchText } from "@agenteschat/client";
import { Icon, ProviderLogo } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import "./session-parts.css";

/** "+17 −5" */
export function LineCounts({ additions, deletions }: { additions: number; deletions: number }) {
  const { i18n } = useTranslation();
  const format = new Intl.NumberFormat(i18n.language);
  if (!additions && !deletions) return null;
  return (
    <span className="line-counts" dir="ltr">
      {additions > 0 && <b data-sign="add">+{format.format(additions)}</b>}
      {deletions > 0 && <b data-sign="del">−{format.format(deletions)}</b>}
    </span>
  );
}

/** Where the work is or, while the pointer rests on the trace, what that column holds. */
export function SessionPlace({ task, peek }: { task: CodingTask; peek?: Stretch | null }) {
  const { t, i18n } = useTranslation();
  return (
    <span className="session-place" data-peek={peek ? "" : undefined}>
      <ProviderLogo id={task.provider} size="xs" label={codingAppLabel(task.provider)} />
      {peek ? (
        <span>
          {stretchText(t, i18n.language, peek)} <LineCounts {...linesOf(peek.steps)} />
        </span>
      ) : (
        <span>{sessionPlace(task)}</span>
      )}
    </span>
  );
}

/** "Checks passaram", "Merge feito": nothing when nobody reported any. */
export function ChecksFact({ task }: { task: CodingTask }) {
  const { t } = useTranslation();
  if (task.prState === "merged")
    return (
      <span className="session-fact" data-ci="passed">
        <Icon name="checks" size={14} />
        {t("coding.session.merged")}
      </span>
    );
  if (task.prState === "closed") return <span className="session-fact">{t("coding.pr.closed")}</span>;
  if (!task.ci) return null;
  const icon = { pending: "clock", passed: "check", failed: "alert" } as const;
  return (
    <span className="session-fact" data-ci={task.ci}>
      <Icon name={icon[task.ci]} size={14} />
      {t(`coding.session.checks.${task.ci}`)}
    </span>
  );
}

export function PullFact({ url }: { url: string | null }) {
  const { t } = useTranslation();
  if (!url) return null;
  const number = /\/(?:pull|merge_requests|pull-requests)\/(\d+)/.exec(url)?.[1];
  return (
    <a className="session-fact session-pr" href={url} target="_blank" rel="noopener noreferrer">
      <Icon name="gitPull" size={14} />
      {number ? `PR #${number}` : t("linkPills.pull")}
    </a>
  );
}

export function FilesFact({ task, files }: { task: CodingTask; files: { additions: number; deletions: number }[] }) {
  const { t } = useTranslation();
  const count = task.changes ? task.changes.files : files.length;
  const lines = task.changes ?? linesOf(files);
  if (!count && !lines.additions && !lines.deletions) return null;
  return (
    <span className="session-fact">
      {count ? t("coding.session.files", { count }) : null}
      <LineCounts {...lines} />
    </span>
  );
}
