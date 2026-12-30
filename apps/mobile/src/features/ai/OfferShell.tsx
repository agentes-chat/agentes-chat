import { whenAt } from "@agenteschat/client/lib/format";
import { useTranslation } from "react-i18next";
import { EventPillAction, EventPillResult, EventPillText, type IconName, Text } from "@/ui";
import { AskWaiting } from "../chat/asks";

/**
 * One offer as a waiting pill, before and after it is taken, as the web's `OfferPill`: its title, the action (tinted)
 * for who may take it, else who may in the text under it and `ask` (one tap to ask them), the agent's why and the detail
 * (an address, names) under the pill too. `done`, how it ended takes only the place of what asked for it, so nothing
 * under it moves.
 */
export function OfferShell({
  icon,
  title,
  why,
  detail,
  done,
  at,
  action,
  aside = false,
  onAction,
  loading,
  blocked,
  ask,
}: {
  icon: IconName;
  title: string;
  why: string;
  detail?: string;
  /** How it ended in a word or two ("Connected"), from live data. */
  done: string | false | null | undefined;
  /** When, where the card kept it. */
  at?: string | undefined;
  action: string | null;
  /** The action asks someone else for it: words alone, the line as tall as without them. */
  aside?: boolean;
  onAction: () => void;
  /** The action is on its way: its button waits. */
  loading?: boolean;
  blocked: string;
  ask?: { label: string; onPress: () => void; disabled: boolean; loading: boolean };
}) {
  const { t, i18n } = useTranslation();
  const time = done && at ? whenAt(t, i18n.language, at) : undefined;
  const asks = action !== null || ask !== undefined;
  // Who may not take it, with nobody to ask, reads how it ended where it said who may.
  const note = action ? null : done && !asks ? [done, time].filter(Boolean).join(" · ") : blocked;
  return (
    <AskWaiting
      forMe={action !== null && !done}
      mark={icon}
      words={title}
      actions={
        done && asks ? (
          <EventPillResult key="done" words={done} time={time} over={action ?? ask?.label} />
        ) : action ? (
          <EventPillAction key="act" primary={!aside} label={action} onPress={onAction} loading={loading} />
        ) : ask ? (
          <EventPillAction
            key="ask"
            label={ask.label}
            onPress={ask.onPress}
            disabled={ask.disabled}
            loading={ask.loading}
          />
        ) : null
      }
      below={
        why || detail || note ? (
          <EventPillText>
            {why ? <Text variant="footnote">{why}</Text> : null}
            {detail ? (
              <Text variant="footnote" tone="muted">
                {detail}
              </Text>
            ) : null}
            {note ? (
              <Text variant="footnote" tone="muted">
                {note}
              </Text>
            ) : null}
          </EventPillText>
        ) : null
      }
    />
  );
}
