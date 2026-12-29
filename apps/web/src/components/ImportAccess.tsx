import type { ImportItemResult } from "@agenteschat/client";
import { joinNames } from "@agenteschat/client/lib/format";
import { Icon, SettingRow, Switch, Tip } from "@agenteschat/ui";
import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { ImportFlowState } from "@/components/ImportFlow";
import { usePersonalView } from "@/hooks/usePersonalView";
import { accessWords, notHere, notHereText, saysAccess } from "@/lib/import-flow";

type Who = NonNullable<ReturnType<typeof accessWords>>;

/** Who will be able to use an agent the import makes; null when the file doesn't say it of any. */
export function accessOf(flow: ImportFlowState, item: ImportItemResult, t: TFunction): Who | null {
  const planned = flow.planned;
  return planned && saysAccess(planned.bundle, planned.items) ? accessWords(t, item, flow.keepAccess) : null;
}

/** An agent's line with who will be able to use them at its end: the names on hover and focus. */
export function WithAccess({ who, children }: { who: Who; children: ReactNode }) {
  return (
    <>
      {children}
      {children ? " · " : ""}
      {who.more.length > 0 ? (
        <Tip
          look="ac-msg__tip imp-who__tip"
          className="imp-who"
          tip={who.more.map((line) => <span key={line}>{line}</span>)}
          tabIndex={0}
          aria-description={who.more.join(". ")}
          // Inside the row's label: a tap for the names doesn't untick the agent.
          onClick={(e) => e.preventDefault()}
        >
          {who.text}
        </Tip>
      ) : (
        who.text
      )}
    </>
  );
}

/**
 * Under the agents that come: keep who could use each one there, and who of them isn't here yet. When the file doesn't
 * say, one line: they are only the importer's.
 */
export function ImportAccess({ flow }: { flow: ImportFlowState }) {
  const { t } = useTranslation();
  const { solo } = usePersonalView();
  const planned = flow.planned;
  if (!planned?.items.some((i) => i.kind === "agent" && i.action === "create")) return null;
  const { bundle, items } = planned;
  if (!saysAccess(bundle, items)) {
    if (solo) return null;
    return (
      <p className="imp-note ac-iconline">
        <Icon name="audienceOwner" size={16} />
        <span>{t("onboarding.import.private")}</span>
      </p>
    );
  }
  const missing = notHere(items, flow.pick);
  const left = bundle.leftOut.filter((l) => l.kind === "owner" || l.kind === "role").map((l) => l.label);
  return (
    <SettingRow
      className="imp-access"
      title={t("onboarding.import.access.keep")}
      sub={left.length > 0 && t("onboarding.import.access.left", { names: joinNames(left, t) })}
      status={missing.length > 0 && notHereText(t, missing)}
    >
      <Switch checked={flow.keepAccess} onCheckedChange={flow.setKeepAccess} disabled={flow.progress !== null} />
    </SettingRow>
  );
}
