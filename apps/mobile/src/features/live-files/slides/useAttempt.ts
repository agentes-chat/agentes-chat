import { LiveEditError } from "@agenteschat/live";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/ui";
import { errorHaptic } from "../../shared/parts";

const SAYS = {
  not_found: "live.slides.errors.notFound",
  too_many: "live.slides.errors.tooMany",
  too_large: "live.slides.errors.tooLarge",
  invalid: "live.slides.errors.invalid",
} as const satisfies Record<LiveEditError["code"], string>;

/** Runs an edit of the presentation. True once it went; refused, nothing changed and it is said why. */
export function useAttempt() {
  const { t } = useTranslation();
  const toast = useToast();
  return useCallback(
    (edit: () => void): boolean => {
      try {
        edit();
        return true;
      } catch (error) {
        errorHaptic();
        toast({ title: t(SAYS[error instanceof LiveEditError ? error.code : "invalid"]), icon: "x" });
        return false;
      }
    },
    [toast, t],
  );
}
