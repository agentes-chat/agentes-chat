import type { JevProvider, JevProviderCheck, JevProviderInput } from "@agenteschat/client";
import {
  useActivateJevProvider,
  useCheckJevProvider,
  useJevProviders,
  useRemoveJevProvider,
  useSaveJevProvider,
} from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import {
  Button,
  Chip,
  type ChipTone,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Icon,
  type IconName,
  Input,
  List,
  Locked,
  SettingNote,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import "./jev-provider.css";

/**
 * The third-party providers that speak TypeSafe's `/v1/systemone` protocol (ADR 0295): the installation's owner
 * adds one in Settings — its address, the model it answers with and, when it wants one, its key — and Jev is then
 * called on it instead of TypeSafe's own API, for every workspace on this server.
 *
 * Only the owner sees this: the API answers 404 to everyone else (ADR 0073 §8), so the list comes back empty for
 * them and the section is left out.
 */

/** What a provider's last check said: the chip's word and its tone. */
const STATE: Record<JevProviderCheck["state"], { icon?: IconName; tone?: ChipTone; word: JevProviderCheck["state"] }> =
  {
    unchecked: { word: "unchecked" },
    ok: { icon: "check", tone: "done", word: "ok" },
    invalid: { icon: "alert", tone: "waiting", word: "invalid" },
    no_credit: { icon: "alert", tone: "waiting", word: "no_credit" },
    rate_limited: { icon: "alert", tone: "waiting", word: "rate_limited" },
    down: { icon: "alert", tone: "waiting", word: "down" },
  };

/**
 * Settings › AI accounts › Usage, under Jev's key: the providers this installation can call Jev on, the one in use,
 * and the form that adds one.
 */
export function JevProviderSection() {
  const { t } = useTranslation();
  const providers = useJevProviders();
  const save = useSaveJevProvider();
  const check = useCheckJevProvider();
  const activate = useActivateJevProvider();
  const remove = useRemoveJevProvider();
  // The provider being edited, and the one being added (null: neither).
  const [editing, setEditing] = useState<JevProvider | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<JevProvider | null>(null);
  // What each provider's own check said last, by name.
  const [states, setStates] = useState<Record<string, JevProviderCheck["state"]>>({});
  const list = providers.data;
  // Not the owner: the API answers 404 and the list is empty, so the section is left out.
  if (list === undefined || list === null) return null;
  const inUse = list.find((p) => p.active) ?? null;
  const close = () => {
    setAdding(false);
    setEditing(null);
  };
  const row = (p: JevProvider) => {
    const state = states[p.name];
    return (
      <div key={p.name} className="ac-list__row jev-providers__row">
        <span className="list-col">
          <span className="ai-accounts__name">{p.name}</span>
          <span className="small muted">
            <span className="jev__fact jev-providers__url">{p.baseUrl}</span>
            {" · "}
            <span className="jev__fact">{p.model}</span>
            {p.keyHint && (
              <>
                {" · "}
                <span className="jev__fact">{t("settings.keyEndsIn", { hint: p.keyHint })}</span>
              </>
            )}
          </span>
          {state && (
            <SettingNote icon={state === "ok" ? "info" : "alert"}>
              {t(`jevProvider.state.${STATE[state].word}`)}
            </SettingNote>
          )}
        </span>
        <span className="ac-acts ac-captail">
          {!p.active && (
            <Button
              size="sm"
              variant="ghost"
              loading={activate.isPending}
              disabled={activate.isPending}
              onClick={() => activate.mutate(p.name)}
            >
              {t("jevProvider.use")}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            loading={check.isPending}
            disabled={check.isPending}
            onClick={() =>
              check.mutate(p.name, {
                onSuccess: (result) => setStates((before) => ({ ...before, [result.name]: result.state })),
              })
            }
          >
            {t("jevProvider.check")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(p)}>
            {t("jevProvider.edit")}
          </Button>
          <Button size="sm" variant="ghost" className="ac-btn--danger" onClick={() => setRemoving(p)}>
            {t("jevProvider.remove")}
          </Button>
        </span>
      </div>
    );
  };
  return (
    <section id="jev-providers" className="jev jev-providers" aria-labelledby="jev-providers-title">
      <List>
        <div className="ac-list__row jev__head ac-mediarow ac-mediarow--row">
          <span className="ac-mediarow__face">
            <Icon name="plug" size={20} />
          </span>
          <span className="ac-mediarow__head">
            <span className="ac-hintline">
              <h3 id="jev-providers-title" className="jev__title">
                {t("jevProvider.title")}
              </h3>
            </span>
          </span>
          <span className="ac-mediarow__end">
            {inUse && (
              <Chip icon="check" tone="done">
                {t("jevProvider.inUse")}
              </Chip>
            )}
          </span>
          <span className="ac-mediarow__body small muted">{t("jevProvider.lead")}</span>
        </div>
        {list.map(row)}
        <div className="ac-list__row jev__body">
          <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
            {t("jevProvider.add")}
          </Button>
        </div>
      </List>
      {(adding || editing) && (
        <ProviderForm
          provider={editing}
          saving={save.isPending}
          error={save.error ? errorText(t, save.error) : null}
          onSave={(input) => save.mutate(input, { onSuccess: close })}
          onClose={close}
        />
      )}
      <Dialog
        open={Boolean(removing)}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={removing ? t("jevProvider.removeTitle", { name: removing.name }) : ""}
        description={t("jevProvider.removeText")}
        closeLabel={t("common.close")}
        size="sm"
      >
        <DialogFooter>
          <Button onClick={() => setRemoving(null)}>{t("common.cancel")}</Button>
          <Button
            variant="danger"
            disabled={remove.isPending}
            loading={remove.isPending}
            onClick={() =>
              remove.mutate(removing?.name ?? "", {
                onSuccess: () => setRemoving(null),
              })
            }
          >
            {t("jevProvider.remove")}
          </Button>
        </DialogFooter>
      </Dialog>
    </section>
  );
}

/**
 * The form for one provider: its name, where it is, the model it answers with and, when it wants one, its key. A
 * key that isn't written keeps the one the provider has now; the button takes it away.
 */
function ProviderForm({
  provider,
  saving,
  error,
  onSave,
  onClose,
}: {
  /** The provider being edited; null: a new one. */
  provider: JevProvider | null;
  saving: boolean;
  /** What the server said, if it said no. */
  error: string | null;
  onSave: (input: JevProviderInput) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(provider?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
  const [model, setModel] = useState(provider?.model ?? "");
  const [apiKey, setApiKey] = useState("");
  // A key that isn't written keeps the one the provider has now; this says to take it away.
  const [dropKey, setDropKey] = useState(false);
  // The fields say what's wrong only after a save was pressed, not while it's being filled in.
  const [touched, setTouched] = useState(false);
  const trimmed = { name: name.trim(), baseUrl: baseUrl.trim(), model: model.trim() };
  const errors = {
    name: trimmed.name ? undefined : t("jevProvider.nameEmpty"),
    baseUrl: !trimmed.baseUrl
      ? t("jevProvider.addressEmpty")
      : /^https?:\/\/\S+$/.test(trimmed.baseUrl)
        ? undefined
        : t("jevProvider.addressShape"),
    model: trimmed.model ? undefined : t("jevProvider.modelEmpty"),
  };
  const ready = !errors.name && !errors.baseUrl && !errors.model;
  const submit = () => {
    setTouched(true);
    if (!ready) return;
    onSave({
      name: trimmed.name,
      baseUrl: trimmed.baseUrl,
      model: trimmed.model,
      // A key that isn't written keeps the one the provider has; an empty one takes it away.
      ...(dropKey ? { apiKey: "" } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={provider ? t("jevProvider.editTitle", { name: provider.name }) : t("jevProvider.addTitle")}
      description={t("jevProvider.formLead")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogBody>
        <Locked when={saving}>
          <Field
            label={t("jevProvider.name")}
            error={touched ? errors.name : undefined}
            example={t("jevProvider.nameExample")}
          >
            <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" spellCheck={false} />
          </Field>
          <Field
            label={t("jevProvider.address")}
            hint={{ name: t("jevProvider.address"), text: t("jevProvider.addressHint") }}
            error={touched ? errors.baseUrl : undefined}
            example={t("jevProvider.addressExample")}
          >
            <Input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="http://127.0.0.1:8000"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <Field
            label={t("jevProvider.model")}
            error={touched ? errors.model : undefined}
            example={t("jevProvider.modelExample")}
          >
            <Input value={model} onChange={(e) => setModel(e.target.value)} autoComplete="off" spellCheck={false} />
          </Field>
          <Field
            label={t("jevProvider.key")}
            error={undefined}
            example={provider?.hasKey ? t("jevProvider.keyKeep") : t("jevProvider.keyNone")}
          >
            <Input
              type="password"
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value);
                setDropKey(false);
              }}
              placeholder={t("jevProvider.keyPlaceholder")}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          {provider?.hasKey && (
            <span className="jev-providers__key">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setDropKey((before) => !before);
                  setApiKey("");
                }}
              >
                {dropKey ? t("jevProvider.keepKey") : t("jevProvider.dropKey")}
              </Button>
              {dropKey && <SettingNote icon="alert">{t("jevProvider.keyDropped")}</SettingNote>}
            </span>
          )}
        </Locked>
        {error && (
          <p className="ac-field__error" role="alert">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" loading={saving} disabled={saving} onClick={submit}>
          {t("common.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
