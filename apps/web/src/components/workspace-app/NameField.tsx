import { APP_ACCOUNT_KEY_CHARS } from "@agenteschat/adapters/app-guards";
import { Field, Input } from "@agenteschat/ui";
import { useTranslation } from "react-i18next";

/** What the app is to call one more account of many of a kind, asked before anything else of it. */
export function NameField({
  called,
  disabled,
}: {
  called: { value: string; set: (value: string) => void };
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const label = t("workspaceApps.accounts.name");
  return (
    <Field label={label} hint={{ name: t("common.about", { label }), text: t("workspaceApps.accounts.nameHint") }}>
      <Input
        value={called.value}
        autoComplete="off"
        spellCheck={false}
        maxLength={APP_ACCOUNT_KEY_CHARS}
        disabled={disabled}
        onChange={(event) => called.set(event.target.value)}
      />
    </Field>
  );
}
