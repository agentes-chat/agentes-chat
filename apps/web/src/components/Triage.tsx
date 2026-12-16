import type { Triage, TriageRow } from "@agenteschat/client/lib/triage";
import {
  BulkBar,
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  Icon,
  Menu,
  MenuRadioGroup,
} from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { workArea } from "@/lib/work-area";

type Props = { triage: Triage; row?: TriageRow };
export function PickRow({ triage: b, row }: Required<Props>) {
  const { t } = useTranslation();
  return (
    <Checkbox
      aria-label={t("drive.select", { title: row.p.title })}
      checked={b.selected.some((r) => r.m.id === row.m.id)}
      disabled={b.locked}
      onCheckedChange={() => b.toggle(row.m.id)}
    />
  );
}
export function QuickActions({ triage, row }: Props) {
  return (
    <>
      {triage.controls(row).map((c) => (
        <Menu
          key={c.key}
          label={c.label}
          trigger={
            <Button
              size="sm"
              variant="quiet"
              wrap
              disabled={c.disabled}
              aria-label={row ? `${c.label} · ${c.current}` : c.label}
              title={c.current}
            >
              {c.key === "status" && row ? (
                <span className="forum-lane" data-status={row.p.status} />
              ) : (
                <Icon name={c.key === "status" ? "clock" : "person"} size={14} />
              )}
              <span className="triage-value">{c.current}</span>
              <Icon name="chevronDown" size={14} />
            </Button>
          }
        >
          <MenuRadioGroup
            label={c.label}
            value={c.value ?? "__mixed"}
            options={c.options}
            onValueChange={(v) => c.options.find((o) => o.value === v)?.run()}
          />
        </Menu>
      ))}
    </>
  );
}
export function TriageBar({ triage: b }: { triage: Triage }) {
  const { t } = useTranslation();
  const count = b.selected.length;
  return (
    <>
      {b.failure && <p role="alert">{b.failure}</p>}
      {count > 0 && (
        <BulkBar
          container={workArea()}
          label={t("drive.selection")}
          count={t("drive.selected", { count })}
          selectAll={{
            label: t("drive.selectAll", { count: b.total }),
            checked: count === b.total ? true : "indeterminate",
            onToggle: count === b.total ? b.clear : b.all,
          }}
          clear={{ label: t("drive.clearSelection"), onClear: b.clear }}
        >
          <QuickActions triage={b} />
        </BulkBar>
      )}
      {b.review && (
        <Dialog open size="sm" title={t("forum.confirm")} onOpenChange={(v) => !v && b.cancel()}>
          <DialogBody>
            <p className="triage-review">{b.review.description}</p>
          </DialogBody>
          <DialogFooter>
            <Button onClick={b.cancel}>{t("common.cancel")}</Button>
            <Button variant="primary" disabled={b.invalid || b.locked} onClick={b.confirm}>
              {t("forum.resolve")}
            </Button>
          </DialogFooter>
        </Dialog>
      )}
    </>
  );
}
