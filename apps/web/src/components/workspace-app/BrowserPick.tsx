import { useAppComputers } from "@agenteschat/client";
import { computerChoices } from "@agenteschat/client/lib/workspace-app-browsers";
import type { BrowserPiece, useReachTicks } from "@agenteschat/client/lib/workspace-app-reach";
import { Button, Icon, SearchSelect } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";

/**
 * Which connected computer an app's browser runs on (ADR 0411 §2), picked by whoever approves it. One that opens none for
 * apps stays in the list with the reason, for that is what somebody can change.
 */
export function BrowserPick({
  piece,
  hand,
  pressed,
}: {
  piece: BrowserPiece;
  hand: ReturnType<typeof useReachTicks>;
  /** How many times its box was pressed with nothing picked: each opens the list. */
  pressed: number;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const computers = useAppComputers(org.id);
  const pick = t("missions.pinned.chooseComputer");
  const search = t("devices.search");
  const choices = computerChoices(t, computers.data ?? [], hand.showsCertificate);
  const picked = choices.find(({ id }) => id === hand.pickOf(piece));
  if (computers.isLoadingError)
    return (
      <Button size="sm" onClick={() => void computers.refetch()}>
        {t("common.retry")}
      </Button>
    );
  return (
    <>
      <div className="wa-reach__picks">
        <SearchSelect
          key={pressed}
          defaultOpen={pressed > 0}
          disabled={choices.length === 0}
          size="sm"
          className="wa-reach__place"
          aria-label={`${pick}: ${piece.label}`}
          value={picked?.id}
          placeholder={computers.data?.length === 0 ? t("computer.target.none") : pick}
          labels={{ search, searchPlaceholder: search, list: pick }}
          options={choices.map(({ id, name, note, held }) => ({
            value: id,
            label: name,
            leading: <Icon name="computer" size={16} />,
            disabled: held,
            ...(note ? { description: note } : {}),
          }))}
          onValueChange={(computer) => hand.pickComputer(piece.id, computer)}
        />
      </div>
      {/* The one it has, that opens none any more. */}
      {picked?.held && <p className="wa-reach__note">{picked.note}</p>}
    </>
  );
}
