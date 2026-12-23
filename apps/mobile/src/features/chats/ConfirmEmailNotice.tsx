import { useMe } from "@agenteschat/client";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { sendConfirmationLink } from "../onboarding/ConfirmEmail";
import { HomeNotice } from "./HomeNotice";

/**
 * On top of Conversas for an account in a workspace whose address was never confirmed (`emailConfirmation`
 * `reminder`, ADR 0006, addendum 2026-11-22), in the outage notices' style, as the web's line: the workspace keeps
 * working; a new link, or a new address (Conta › E-mail).
 */
export function ConfirmEmailNotice() {
  const { t } = useTranslation();
  const toast = useToast();
  const user = useMe().data?.user;
  const [sending, setSending] = useState(false);
  if (user?.emailConfirmation !== "reminder") return null;
  const title = t("auth.confirm.banner");
  const sub = user.emailUndelivered
    ? t(`auth.confirm.undelivered.${user.emailUndelivered}`, { email: user.email })
    : t("auth.confirm.bannerSub", { email: user.email });
  const resend = async () => {
    setSending(true);
    const refused = await sendConfirmationLink(t, user.email);
    setSending(false);
    toast(refused ? { title: refused, icon: "x" } : { title: t("auth.newLinkSent", { email: user.email }) });
  };
  return (
    <HomeNotice icon="mail" waiting title={title} sub={sub}>
      <Button
        variant="primary"
        size="sm"
        wide
        label={t("auth.sendNewLink")}
        loading={sending}
        disabled={sending}
        onPress={() => void resend()}
      />
      <Button
        variant="ghost"
        size="sm"
        wide
        label={t("auth.confirm.change")}
        disabled={sending}
        onPress={() => router.push("/me/email")}
      />
    </HomeNotice>
  );
}
