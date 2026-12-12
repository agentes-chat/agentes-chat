import type { RunJudgeFallback } from "@agenteschat/client";
import { useTranslation } from "react-i18next";
import { Text } from "@/ui";

/** "The model judge timed out, so it ran on opus at high effort": a run whose judge couldn't choose its model. */
export function JudgeFallbackLine({ fallback }: { fallback: RunJudgeFallback }) {
  const { t } = useTranslation();
  return (
    <Text variant="footnote" tone="muted">
      {t(`runJudgeFallback.${fallback.cause}` as "runJudgeFallback.timeout", {
        model: fallback.model ?? t("runJudgeFallback.topTier"),
        effort: t(`agentPage.work.brain.effortsLower.${fallback.effort}` as "agentPage.work.brain.effortsLower.high"),
      })}
    </Text>
  );
}
