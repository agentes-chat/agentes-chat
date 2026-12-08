import type { PluginId, PluginRecipe } from "@agenteschat/client";
import { Alert, Button, Icon } from "@agenteschat/ui";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { ConnectorIcon } from "@/components/ConnectorIcon";
import "@/components/plugins.css";

/*
 * Plugins in the connectors store (ADR 0280): their words, their marks, what an entry is beside its name and the notice
 * a plugin's page opens with.
 */

/** Each plugin's words under `plugins.<key>` (an i18n key can't hold the id's dash). */
const WORDS = {
  whatsapp: "whatsapp",
  "x-api": "xApi",
  telegram: "telegram",
  "app-store-connect": "appStoreConnect",
  "google-play": "googlePlay",
} as const satisfies Record<PluginId, string>;

export type PluginWords = (typeof WORDS)[PluginId];

export const pluginWords = (id: PluginId): PluginWords => WORDS[id];

export const pluginName = (t: TFunction, id: PluginId) => t(`plugins.${WORDS[id]}.name`);

/** A plugin's mark: one of ours in `/connectors/`, in its brand's color. */
export const pluginMark = (recipe: Pick<PluginRecipe, "brand" | "brandColor">) => ({
  iconUrl: `/connectors/${recipe.brand}.svg`,
  brandColor: recipe.brandColor,
});

export function PluginMark({ recipe, size = "md" }: { recipe: PluginRecipe; size?: "md" | "lg" }) {
  const { t } = useTranslation();
  return <ConnectorIcon def={pluginMark(recipe)} label={pluginName(t, recipe.id)} size={size} />;
}

/** What a store entry is, beside its name: a plugin goes on one agent, MCP is the workspace's. */
export function KindTag({ kind }: { kind: "plugin" | "mcp" }) {
  const { t } = useTranslation();
  return (
    <span className="store-kind">
      <Icon name={kind === "plugin" ? "agent" : "plug"} size={14} inline />
      <span className="store-kind__text">{t(`plugins.kind.${kind}`)}</span>
    </span>
  );
}

/**
 * What to know before installing, first on a plugin's page: it isn't the service's own app, or the person's account
 * pays for its use; and the store's other way to the same service, when it has one (`onOther`).
 */
export function PluginNotice({ recipe, onOther }: { recipe: PluginRecipe; onOther?: () => void }) {
  const { t } = useTranslation();
  if (!recipe.notice) return null;
  const words = WORDS[recipe.id];
  if (words !== "whatsapp" && words !== "xApi") return null;
  return (
    <Alert tone="neutral" icon={recipe.notice === "paid" ? "coin" : "alert"} iconTone="warn" className="plugin-notice">
      <b>{t(`plugins.${words}.notice.title`)}</b>
      <span className="plugin-notice__text">{t(`plugins.${words}.notice.text`)}</span>
      {onOther && (
        <Button variant="link" className="plugin-notice__other" onClick={onOther}>
          {t(`plugins.${words}.notice.other`)}
          <Icon name="chevronRight" size={14} />
        </Button>
      )}
    </Alert>
  );
}
