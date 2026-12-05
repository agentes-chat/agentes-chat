import { type AiRouting, type JevTargetInput, useSaveJevKey } from "@agenteschat/client";
import { errorCode, errorText } from "@agenteschat/client/lib/errors";
import { keyLooksValid } from "@agenteschat/client/lib/providers";
import { Button } from "@agenteschat/ui";
import { Fragment, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { JEV_KEY_MIN, JevSteps, JevWhy } from "@/components/ai/Jev";
import { JevOther, otherSaveError } from "@/components/ai/JevOther";
import { Box } from "./Shell";
import "./jev-step.css";

const VIA_LINK = {
  typesafe: "onboarding.jev.viaTypesafe",
  openrouter: "onboarding.jev.viaOpenRouter",
  other: "onboarding.jev.viaOther",
} as const;

/**
 * Jev's key on a self-hosted server's onboarding (ADR 0073 §10), for its pinned owner while it has none: why the team
 * works better with it, the steps to its key (paid at TypeSafe, or through OpenRouter), and "Fazer depois" beside
 * "Ligar o Jev". The team and Jev's mark stand on the box (the page's cast). Turning it on saves and checks the key
 * typed: refused, said under it; out of credit, kept and said, and the next press goes on (`onDone`). Another provider
 * of the same API (§11) is the form of Settings, saved by the same button: the server checks its key and model first.
 */
export function JevStep({
  routing,
  busy,
  onDone,
}: {
  routing?: AiRouting["by"];
  /** The AI step being answered meanwhile. */
  busy: boolean;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const save = useSaveJevKey();
  const [via, setVia] = useState<"typesafe" | "openrouter" | "other">("typesafe");
  // What the other provider's form would save, or null while it can't.
  const [other, setOther] = useState<({ apiKey: string } & JevTargetInput) | null>(null);
  const onDraft = useCallback((input: typeof other) => {
    setOther(input);
    setError(null);
  }, []);
  const [draft, setDraft] = useState("");
  // What was answered for the key as typed: refused, or saved for an account with no credit yet.
  const [done, setDone] = useState<{ text: string; saved: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const typed = draft.trim();
  // A key typed and not answered for yet is saved first; one kept without credit goes on.
  const saves = typed !== "" && typed !== done?.text;
  const waiting = busy || save.isPending;
  const turnOn = async () => {
    if (via === "other") {
      if (!other) return;
      const saved = await save.mutateAsync(other).catch((e: unknown) => {
        setError(otherSaveError(t, e, other.provider ?? "other"));
        return null;
      });
      if (saved) onDone();
      return;
    }
    if (!saves) {
      onDone();
      return;
    }
    if (via === "openrouter" && !keyLooksValid("openrouter", typed)) {
      setError(t("jev.openRouter.shape"));
      return;
    }
    const saved = await save.mutateAsync(typed).catch((e: unknown) => {
      // Only a refusal answers for this text: after a limit or an outage, the same key can be tried again. An
      // OpenRouter key is refused in OpenRouter's words, whichever steps it was pasted in.
      const refused = errorCode(e) === "jev_key_invalid";
      if (refused) setDone({ text: typed, saved: false });
      setError(refused && typed.startsWith("sk-or-") ? t("jev.openRouter.invalid") : errorText(t, e));
      return null;
    });
    if (!saved) return;
    if (saved.state === "no_credit") {
      setDone({ text: typed, saved: true });
      return;
    }
    onDone();
  };
  const keptNoCredit = done?.saved && done.text === typed;
  return (
    <Box
      title={t("onboarding.jev.title")}
      lead={t("onboarding.jev.lead")}
      note={
        <button type="button" className="onbx__back onbx__back--text" disabled={waiting} onClick={onDone}>
          {t("onboarding.jev.later")}
        </button>
      }
      acts={
        <Button
          variant="primary"
          kbd={["↵"]}
          data-enter=""
          loading={waiting}
          disabled={waiting || (via === "other" ? !other : saves ? typed.length < JEV_KEY_MIN : !keptNoCredit)}
          onClick={() => void turnOn()}
        >
          {t("jev.openRouter.turnOn")}
        </Button>
      }
    >
      <JevWhy routing={routing} />
      <div className="jevstep__how">
        {via === "other" ? (
          <JevOther saving={save.isPending} error={error} onSave={() => void turnOn()} onDraft={onDraft} focus />
        ) : (
          <JevSteps
            via={via}
            value={draft}
            onChange={(value) => {
              setDraft(value);
              setError(null);
            }}
            error={error}
            saved={
              keptNoCredit
                ? via === "openrouter"
                  ? t("jev.openRouter.line.no_credit")
                  : t("jev.steps.savedNoCredit")
                : null
            }
          />
        )}
      </div>
      <p className="onbx__help">
        {t("onboarding.jev.without")}{" "}
        {(["typesafe", "openrouter", "other"] as const)
          .filter((v) => v !== via)
          .map((v, i) => (
            <Fragment key={v}>
              {i > 0 && " · "}
              <button
                type="button"
                className="ac-link onb__link"
                onClick={() => {
                  setVia(v);
                  setError(null);
                }}
              >
                {t(VIA_LINK[v])}
              </button>
            </Fragment>
          ))}
      </p>
    </Box>
  );
}
