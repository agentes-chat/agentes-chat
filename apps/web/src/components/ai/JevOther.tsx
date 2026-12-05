import type { JevKey, JevModel, JevProvider, JevTargetInput } from "@agenteschat/client";
import { useJevModels } from "@agenteschat/client";
import { errorCode, errorText } from "@agenteschat/client/lib/errors";
import { formatDecimal } from "@agenteschat/client/lib/format";
import {
  Button,
  Field,
  Input,
  Locked,
  ProviderLogo,
  SearchSelect,
  Select,
  type SelectOption,
  SettingNote,
} from "@agenteschat/ui";
import type { TFunction } from "i18next";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

/*
 * Jev at another provider that serves TypeSafe's System One API (ADR 0073 §11): OpenCode Zen and Go, Command Code,
 * Cloudflare's Clef models, or an address of the owner's own. The owner picks the provider, types what it needs (an
 * address, Cloudflare's account id) and its key, and picks a decision model from its list, or types one where it
 * lists none. The server checks the key and the model with one call before anything is kept.
 */

/** The providers this form offers, in the order shown: TypeSafe and OpenRouter have their own steps. */
export const OTHER_PROVIDERS = ["opencode", "opencode-go", "commandcode", "cloudflare", "other"] as const;
export type OtherProvider = (typeof OTHER_PROVIDERS)[number];
export const isOtherProvider = (p: JevProvider | null | undefined): p is OtherProvider =>
  (OTHER_PROVIDERS as readonly string[]).includes(p ?? "");

/** Where each one's keys are made. */
const KEYS_PAGE: Record<OtherProvider, string | null> = {
  opencode: "https://opencode.ai/console",
  "opencode-go": "https://opencode.ai/console",
  commandcode: "https://commandcode.ai",
  cloudflare: "https://dash.cloudflare.com/profile/api-tokens",
  other: null,
};
const LOGO: Record<OtherProvider, string> = {
  opencode: "opencode",
  "opencode-go": "opencode",
  commandcode: "commandcode",
  cloudflare: "custom",
  other: "custom",
};

/**
 * Why saving at another provider was refused, named for that provider: its key (never TypeSafe's words), or the model
 * it refused in its own words.
 */
export function otherSaveError(t: TFunction, e: unknown, provider: JevProvider): string {
  const code = errorCode(e);
  if (code === "jev_key_invalid")
    return t("jev.other.line.invalid", {
      provider: t(`jev.other.providers.${isOtherProvider(provider) ? provider : "other"}`),
    });
  if (code === "jev_model_refused")
    return `${t("jev.other.modelRefused")} ${e instanceof Error ? e.message : ""}`.trim();
  return errorText(t, e);
}

/** `value` once it stopped changing for `ms`: a model list is read once typing pauses, not on every key. */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** As Jev's own key field: a list is read with a typed key, and Save is on, from this length. */
const JEV_KEY_MIN = 8;
const ACCOUNT_ID = /^[0-9a-f]{32}$/i;
const URL_LIKE = /^https?:\/\/\S+$/i;

export interface JevOtherProps {
  /** The current key's target, when replacing one at another provider: its choices come back. */
  current?: JevKey["target"];
  saving?: boolean;
  /** Why the last save was refused, under the form. */
  error?: string | null;
  onSave: (input: { apiKey: string } & JevTargetInput) => void;
  onCancel?: () => void;
  focus?: boolean;
  /**
   * Where the page has its own main button (the onboarding's "Ligar o Jev"): the form has no buttons and hands up what
   * would be saved, or null while it can't be.
   */
  onDraft?: (input: ({ apiKey: string } & JevTargetInput) | null) => void;
}

export function JevOther({ current, saving, error, onSave, onCancel, focus, onDraft }: JevOtherProps) {
  const { t, i18n } = useTranslation();
  const from = isOtherProvider(current?.provider) ? current : null;
  const [provider, setProvider] = useState<OtherProvider>((from?.provider as OtherProvider | undefined) ?? "opencode");
  const [baseURL, setBaseURL] = useState(from?.baseURL ?? "");
  const [accountId, setAccountId] = useState(from?.accountId ?? "");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState(from?.model ?? "");
  const [visionModel, setVisionModel] = useState(from?.visionModel ?? "");
  const [price, setPrice] = useState(from?.inputPrice != null ? String(from.inputPrice) : "");
  // The price follows the model chosen from a list until the owner types one.
  const [priceTyped, setPriceTyped] = useState(from?.inputPrice != null);

  const where = useDebounced(
    provider === "other" ? baseURL.trim() : provider === "cloudflare" ? accountId.trim() : "",
    400,
  );
  const key = useDebounced(apiKey.trim(), 400);
  // A list is read once the provider has what it needs: an address, or Cloudflare's account.
  const ready = provider === "other" ? URL_LIKE.test(where) : provider === "cloudflare" ? ACCOUNT_ID.test(where) : true;
  const listed = useJevModels(
    ready
      ? {
          provider,
          ...(provider === "other" ? { baseURL: where } : {}),
          ...(provider === "cloudflare" ? { accountId: where } : {}),
          ...(key.length >= JEV_KEY_MIN ? { apiKey: key } : {}),
        }
      : null,
  );
  const models: JevModel[] = listed.data?.models ?? [];
  const chosen = models.find((m) => m.id === model);

  // A model picked from the list brings its price; one that reads images is offered for screenshots too.
  useEffect(() => {
    if (!priceTyped && chosen?.inputPrice !== undefined) setPrice(String(chosen.inputPrice));
  }, [chosen, priceTyped]);

  const pick = (p: OtherProvider) => {
    setProvider(p);
    setModel("");
    setVisionModel("");
    setPriceTyped(false);
    setPrice("");
  };

  const priceValue = price.trim() === "" ? null : Number(price.replace(",", "."));
  const priceBad = priceValue !== null && !(Number.isFinite(priceValue) && priceValue >= 0 && priceValue <= 1000);
  const complete = apiKey.trim().length >= JEV_KEY_MIN && model.trim() !== "" && ready && !priceBad;
  const canSave = complete && !saving;

  const usd = (n: number) => formatDecimal(i18n.language, n);
  const option = (m: JevModel): SelectOption => ({
    value: m.id,
    label: m.label ?? m.id,
    description: [
      m.label ? m.id : null,
      m.inputPrice !== undefined ? t("jev.other.pricePerM", { price: usd(m.inputPrice) }) : null,
      m.images ? t("jev.other.readsImages") : null,
    ]
      .filter(Boolean)
      .join(" · "),
  });
  const modelOptions = models.map(option);
  // Screenshots go to a model that reads images, or to none.
  const visionOptions = [{ value: "", label: t("jev.other.noVision") }, ...models.filter((m) => m.images).map(option)];

  const draft = (): { apiKey: string } & JevTargetInput => ({
    apiKey: apiKey.trim(),
    provider,
    ...(provider === "other" ? { baseURL: baseURL.trim() } : {}),
    ...(provider === "cloudflare" ? { accountId: accountId.trim() } : {}),
    model: model.trim(),
    visionModel: visionModel.trim() || null,
    inputPrice: priceValue,
  });
  const save = () => onSave(draft());
  // The page's own button saves what the form holds: told on every change, null while it can't be saved.
  const savable = complete ? JSON.stringify(draft()) : "";
  useEffect(() => {
    onDraft?.(savable ? JSON.parse(savable) : null);
  }, [savable, onDraft]);

  const keysPage = KEYS_PAGE[provider];
  const typed = ready && listed.isFetched && !listed.data?.listed;

  return (
    <div className="jev-other">
      <Field label={t("jev.other.provider")}>
        <Select<OtherProvider>
          value={provider}
          onValueChange={pick}
          options={OTHER_PROVIDERS.map((p) => ({
            value: p,
            label: t(`jev.other.providers.${p}`),
            description: t(`jev.other.providers.${p}Text`),
            leading: <ProviderLogo id={LOGO[p]} size="sm" />,
          }))}
        />
      </Field>

      {provider === "other" && (
        <Field label={t("jev.other.address")} example={t("jev.other.addressExample")}>
          <Input
            value={baseURL}
            spellCheck={false}
            autoComplete="off"
            placeholder="https://gateway.example.com/v1"
            onChange={(e) => setBaseURL(e.target.value)}
          />
        </Field>
      )}
      {provider === "cloudflare" && (
        <Field label={t("jev.other.account")} example={t("jev.other.accountExample")}>
          <Input
            value={accountId}
            spellCheck={false}
            autoComplete="off"
            invalid={accountId.trim() !== "" && !ACCOUNT_ID.test(accountId.trim())}
            onChange={(e) => setAccountId(e.target.value)}
          />
        </Field>
      )}

      <Field
        label={t(provider === "cloudflare" ? "jev.other.token" : "jev.other.key")}
        example={t("jev.steps.sealed")}
        labelAside={
          keysPage ? (
            <a href={keysPage} target="_blank" rel="noreferrer">
              {t("jev.other.keysPage")}
            </a>
          ) : undefined
        }
      >
        <Locked when={Boolean(saving)}>
          <Input
            type="password"
            value={apiKey}
            autoComplete="off"
            spellCheck={false}
            autoFocus={focus}
            onChange={(e) => setApiKey(e.target.value)}
          />
        </Locked>
      </Field>

      <Field
        label={t("jev.other.model")}
        example={typed ? t("jev.other.typeModel") : listed.isFetching ? t("jev.other.reading") : undefined}
      >
        {typed || !ready ? (
          <Input value={model} spellCheck={false} autoComplete="off" onChange={(e) => setModel(e.target.value)} />
        ) : (
          <SearchSelect
            value={model || undefined}
            onValueChange={setModel}
            options={modelOptions}
            placeholder={t("jev.other.pickModel")}
            labels={{
              search: t("models.search"),
              searchPlaceholder: t("models.search"),
              noResults: t("models.noResults"),
              list: t("models.list"),
            }}
          />
        )}
      </Field>

      {!typed && visionOptions.length > 1 && (
        <Field label={t("jev.other.vision")} hint={{ name: t("jev.other.vision"), text: t("jev.other.visionHint") }}>
          <Select value={visionModel} onValueChange={setVisionModel} options={visionOptions} />
        </Field>
      )}

      <Field
        label={t("jev.other.price")}
        hint={{ name: t("jev.other.price"), text: t("jev.other.priceHint") }}
        error={priceBad ? t("jev.other.priceInvalid") : undefined}
        example={price.trim() === "" ? t("jev.other.unpriced") : undefined}
      >
        <Input
          inputMode="decimal"
          value={price}
          placeholder="0.042"
          onChange={(e) => {
            setPrice(e.target.value);
            setPriceTyped(true);
          }}
        />
      </Field>

      {provider === "cloudflare" && <SettingNote icon="info">{t("jev.other.cloudflareFree")}</SettingNote>}
      {error && (
        <p className="jev-steps__below ac-field__error" role="alert">
          {error}
        </p>
      )}
      {!onDraft && (
        <span className="ac-acts">
          <Button size="sm" variant="primary" disabled={!canSave} loading={saving} onClick={save}>
            {t("jev.other.save")}
          </Button>
          {onCancel && (
            <Button size="sm" variant="ghost" onClick={onCancel}>
              {t("common.cancel")}
            </Button>
          )}
        </span>
      )}
    </div>
  );
}
