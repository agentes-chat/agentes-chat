import { useAuthConfig } from "@agenteschat/client";
import { helpCenterUrl, whatsNewUrl } from "@agenteschat/client/lib/server";
import { Icon, type IconName, Menu, MenuItem, MenuSeparator } from "@agenteschat/ui";
import { Fragment, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { openFeedback } from "@/lib/feedback";
import { useSupportChat } from "./SupportChat";

export interface HelpAction {
  key: "contact" | "center" | "feedback" | "news";
  icon: IconName;
  label: string;
  /** Opens a page of the public site in a new tab. */
  external?: boolean;
  /** Set apart from the ways to reach us by a line. */
  apart?: boolean;
  run: () => void;
}

/**
 * The ways to get help, in the Help menu and in Go to's Help group: Contact us (where this server has a support chat),
 * the docs, Send feedback (where it takes feedback), then what changed lately.
 */
export function useHelpActions(): HelpAction[] {
  const { t, i18n } = useTranslation();
  const supportChat = useSupportChat();
  const feedback = useAuthConfig().data?.feedback === true;
  // The same list while nothing it shows changes: Go to builds its items from it.
  const show = useRef(supportChat.show);
  show.current = supportChat.show;
  const chat = Boolean(supportChat.chat);
  const locale = i18n.language;
  return useMemo(() => {
    const site = (url: string) => () => void window.open(url, "_blank", "noopener");
    const actions: HelpAction[] = [];
    if (chat)
      actions.push({ key: "contact", icon: "comment", label: t("supportChat.open"), run: () => show.current(true) });
    actions.push({
      key: "center",
      icon: "book",
      label: t("help.center"),
      external: true,
      run: site(helpCenterUrl(locale)),
    });
    if (feedback)
      actions.push({ key: "feedback", icon: "message", label: t("feedback.open"), run: () => openFeedback() });
    actions.push({
      key: "news",
      icon: "sparkle",
      label: t("help.whatsNew"),
      external: true,
      apart: true,
      run: site(whatsNewUrl(locale)),
    });
    return actions;
  }, [chat, feedback, locale, t]);
}

/**
 * The Help menu behind a "?" tile: at the foot of a team's tool column, over your face (its menu opens on the right),
 * or beside Settings at the foot of a personal workspace's sidebar (`inline`, a 32 tile whose menu opens up).
 */
export function HelpMenu({ inline = false }: { inline?: boolean }) {
  const { t } = useTranslation();
  const actions = useHelpActions();
  const label = t("help.title");
  // The chat's panel and the feedback dialog open once the menu is gone, so focus goes to them, not back to the tile. A
  // site page opens at once, while the click still counts as the person's (a popup blocker lets it through).
  const afterMenu = useRef<(() => void) | null>(null);
  return (
    <Menu
      onClosed={() => {
        afterMenu.current?.();
        afterMenu.current = null;
      }}
      side={inline ? "top" : "right"}
      align={inline ? "start" : "end"}
      label={label}
      className="help-menu"
      trigger={
        <button type="button" className="sidebar__tile sidebar__help" aria-label={label} title={label}>
          <Icon name="question" />
        </button>
      }
    >
      {actions.map((a) => (
        <Fragment key={a.key}>
          {a.apart && <MenuSeparator />}
          <MenuItem
            icon={a.icon}
            hint={a.external ? <Icon name="external" size={16} tone="muted" /> : undefined}
            onSelect={() => {
              if (a.external) a.run();
              else afterMenu.current = a.run;
            }}
          >
            {a.label}
          </MenuItem>
        </Fragment>
      ))}
    </Menu>
  );
}
