import { APP_ACCOUNT_KEY_CHARS } from "@agenteschat/adapters/app-guards";
import { useTranslation } from "react-i18next";
import { GroupedFooter, GroupedHeader, GroupedList } from "@/ui";
import { NEXT_FIELD } from "../settings/parts";
import { InputField } from "../vault/parts";

/** What the app is to call one more account of many of a kind, asked before anything else of it. */
export function NameField({ called }: { called: { value: string; set: (value: string) => void } }) {
  const { t } = useTranslation();
  const label = t("workspaceApps.accounts.name");
  return (
    <>
      <GroupedHeader>{label}</GroupedHeader>
      <GroupedList>
        <InputField
          label={label}
          value={called.value}
          onChange={called.set}
          autoCapitalize="none"
          maxLength={APP_ACCOUNT_KEY_CHARS}
          {...NEXT_FIELD}
        />
      </GroupedList>
      <GroupedFooter>{t("workspaceApps.accounts.nameHint")}</GroupedFooter>
    </>
  );
}
