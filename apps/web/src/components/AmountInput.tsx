import { tidyAmount } from "@agenteschat/client/lib/amounts";
import { usdSign } from "@agenteschat/client/lib/format";
import { AffixInput, Input } from "@agenteschat/ui";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";

/**
 * An amount in dollars typed the person's own way: left, the field shows it as it will be saved. `bare` where the
 * dollar's sign stands outside the field.
 */
export function AmountInput({
  value,
  onValueChange,
  onBlur,
  bare = false,
  ...rest
}: Omit<ComponentProps<typeof Input>, "value" | "onChange" | "inputMode"> & {
  value: string;
  onValueChange: (text: string) => void;
  bare?: boolean;
}) {
  const locale = useTranslation().i18n.language;
  const field: ComponentProps<typeof Input> = {
    ...rest,
    inputMode: "decimal",
    value,
    onChange: (e) => onValueChange(e.target.value),
    onBlur: (e) => {
      const shown = tidyAmount(value, locale);
      if (shown !== value) onValueChange(shown);
      onBlur?.(e);
    },
  };
  return bare ? <Input {...field} /> : <AffixInput prefix={usdSign(locale)} {...field} />;
}
