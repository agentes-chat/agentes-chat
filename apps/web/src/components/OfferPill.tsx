import { whenAt } from "@agenteschat/client/lib/format";
import { EventPillResult, type IconName } from "@agenteschat/ui";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { RequestOpen } from "@/components/RequestCard";

/**
 * An agent's offer (ADR 0061), before and after it is taken: one pill that keeps its words, its reason and its details,
 * so nothing under it moves. How it ended (`done`) takes only the place of what asked for it: the button, or, for
 * who may not press it, the line that said who may.
 */
export function OfferPill({
  mine,
  done,
  at,
  who,
  action,
  below,
  ...pill
}: {
  /** The viewer may take it. */
  mine: boolean;
  icon: IconName;
  label: string;
  morphKey?: string;
  /** How it ended in a word or two ("Connected"), from live data. */
  done?: string | false | undefined;
  /** When, where the card kept it. */
  at?: string | undefined;
  /** For who may not take it: who may. */
  who?: ReactNode;
  action?: ReactNode;
  /** Its reason and its details. */
  below?: ReactNode;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const result = done && (
    <EventPillResult time={at && whenAt(t, i18n.language, at)} over={!who && action}>
      {done}
    </EventPillResult>
  );
  return (
    <RequestOpen
      {...pill}
      mine={mine && !done}
      action={result ? !who && result : action}
      below={
        <>
          {below}
          {who && (result || who)}
        </>
      }
    />
  );
}
