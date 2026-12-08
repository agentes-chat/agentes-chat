import { ApiError } from "@agenteschat/client";
import { sealSecret, secretAad } from "@agenteschat/client/lib/secret-box";
import { secretValueProblem } from "@agenteschat/client/lib/secret-requests";
import type { ViewApi, ViewSecret, ViewSecretValue } from "@agenteschat/client/lib/surface-view";
import { Button, Checkbox, CodeInput, Field, Input, Segmented } from "@agenteschat/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { savesToVault } from "@/components/vault/VaultSave";
import { navigateAway } from "@/lib/navigate";
import { Said } from "./Said";

type Scope = "personal" | "team";

/**
 * A secret view (ADR 0187 §12): one field where the person types a password or key they were asked for in the outside
 * chat. For the Vault, the value goes to our server once, to be sealed there; for an agent's request, it is sealed
 * here to the agent's computer, as the app's card does. Either way it never enters the chat, and the page takes one
 * answer.
 */
export function SecretView({
  api,
  orgId,
  onError,
}: {
  api: ViewApi;
  /** The workspace the request is bound to, in the sealed box's AAD. */
  orgId: string;
  onError: (error: unknown) => void;
}) {
  const { t } = useTranslation();
  const page = useQuery({ queryKey: ["surface-view", "data", "secret"], queryFn: api.secret, retry: false });
  const [done, setDone] = useState<string | null>(null);
  const { error } = page;
  useEffect(() => {
    if (error) onError(error);
  }, [error, onError]);

  const data = page.data;
  if (done && data) {
    const back = data.backUrl && data.surface;
    return (
      <Said title={done}>
        {back ? (
          <Button variant="primary" size="lg" block onClick={() => navigateAway(data.backUrl)}>
            {t("surface.view.secret.back", { surface: data.surface })}
          </Button>
        ) : undefined}
      </Said>
    );
  }
  if (!data) {
    if (!page.isError) return <Said title={t("surface.view.opening")} busy />;
    return (
      <Said title={t("surface.view.failed.title")}>
        <Button variant="primary" size="lg" block onClick={() => void page.refetch()}>
          {t("common.retry")}
        </Button>
      </Said>
    );
  }
  return <SecretForm api={api} orgId={orgId} data={data} onDone={setDone} onError={onError} />;
}

function SecretForm({
  api,
  orgId,
  data,
  onDone,
  onError,
}: {
  api: ViewApi;
  orgId: string;
  data: ViewSecret;
  onDone: (title: string) => void;
  onError: (error: unknown) => void;
}) {
  const { t } = useTranslation();
  const keepId = useId();
  const { draft, request } = data;
  const agent = data.agent ?? t("channel.unknownAgent");
  const [value, setValue] = useState("");
  const [username, setUsername] = useState(draft?.username ?? request?.username ?? "");
  const [scope, setScope] = useState<Scope>(draft?.scope ?? "personal");
  const [keep, setKeep] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const login = draft ? draft.kind === "login" : request?.target.kind === "site";
  const codeDigits = request?.codeDigits ?? null;
  const savable = request ? savesToVault(request) : false;
  const title = draft?.title ?? request?.label ?? "";

  // Nothing typed outlives the page's send: the mutation forgets it as soon as it ends (`gcTime: 0`, `reset`).
  const ended = (error: unknown) => {
    if (error instanceof ApiError && (error.code === "view.gone" || error.status === 409)) return onError(error);
    setProblem(t("surface.view.failed.title"));
  };
  const send = useMutation({
    meta: { silent: true },
    gcTime: 0,
    mutationFn: async (typed: string): Promise<string> => {
      const kept: ViewSecretValue = { value: typed, ...(login ? { username } : {}), scope };
      if (draft) {
        await api.saveSecret(kept);
        return t("surface.view.secret.done.saved");
      }
      if (!request?.publicKey) throw new ApiError(404, "view.gone", "");
      const aad = secretAad({ requestId: request.id, orgId, name: request.name, target: request.target });
      const box = await sealSecret(request.publicKey, typed, aad);
      await api.answerSecret({ box, ...(savable && keep ? { keep: kept } : {}) });
      return t("surface.view.secret.done.sent", { agent });
    },
    onSuccess: (said) => {
      setValue("");
      onDone(said);
    },
    onError: ended,
  });
  const decline = useMutation({
    meta: { silent: true },
    mutationFn: api.declineSecret,
    onSuccess: () => {
      if (data.backUrl) navigateAway(data.backUrl);
      else onError(new ApiError(404, "view.gone", ""));
    },
    onError: ended,
  });
  const busy = send.isPending || decline.isPending;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const wrong = secretValueProblem(value);
    if (wrong) return setProblem(t(wrong));
    if (codeDigits && value.length !== codeDigits) return setProblem(t("vault.card.codeShort", { count: codeDigits }));
    setProblem(null);
    send.mutate(value, { onSettled: () => send.reset() });
  };

  const lead = draft ? t("surface.view.secret.lead.vault") : t("surface.view.secret.lead.request", { agent });
  const valueLabel = login ? t("vault.field.password") : t("vault.field.value");
  return (
    <Said title={t("surface.view.title.secret", { title })} lead={lead}>
      <form className="sv-secret" onSubmit={submit} noValidate>
        {draft?.website && <p className="sv-secret__site">{new URL(draft.website).host}</p>}
        {login && (
          <Field label={t("vault.field.username")}>
            <Input
              value={username}
              autoComplete="username"
              spellCheck={false}
              disabled={busy || Boolean(request)}
              onChange={(e) => setUsername(e.target.value)}
            />
          </Field>
        )}
        <Field label={valueLabel} error={problem ?? undefined}>
          {codeDigits ? (
            <CodeInput
              length={codeDigits}
              value={value}
              onChange={setValue}
              label={valueLabel}
              boxLabel={(n, total) => t("vault.card.codeBox", { n, total })}
              invalid={Boolean(problem)}
              disabled={busy}
            />
          ) : (
            <Input
              type="password"
              // A login lets the phone's password manager fill or keep it; a key is nobody's saved password.
              autoComplete={login ? (draft ? "new-password" : "current-password") : "off"}
              spellCheck={false}
              value={value}
              placeholder={t("secret.placeholder")}
              invalid={Boolean(problem)}
              disabled={busy}
              onChange={(e) => setValue(e.target.value)}
              autoFocus
            />
          )}
        </Field>
        {draft?.canTeam && (
          <Segmented<Scope>
            value={scope}
            onValueChange={setScope}
            label={t("vault.access.peopleTitle")}
            disabled={busy}
            block
            options={[
              { value: "personal", label: t("surface.view.secret.scope.personal") },
              { value: "team", label: t("surface.view.secret.scope.team") },
            ]}
          />
        )}
        {draft && draft.agents.length > 0 && (
          <p className="sv-secret__note">{t("surface.view.secret.usedBy", { agents: draft.agents.join(", ") })}</p>
        )}
        {savable && (
          <div className="sv-secret__keep">
            <Checkbox id={keepId} checked={keep} disabled={busy} onCheckedChange={setKeep} />
            <label htmlFor={keepId}>{t("surface.view.secret.keep")}</label>
          </div>
        )}
        <div className="sv-secret__acts">
          <Button type="submit" variant="primary" size="lg" block loading={send.isPending} disabled={decline.isPending}>
            {draft ? t("surface.view.secret.save") : t("surface.view.secret.send")}
          </Button>
          <Button
            type="button"
            size="lg"
            block
            loading={decline.isPending}
            disabled={send.isPending}
            onClick={() => decline.mutate()}
          >
            {t("surface.view.secret.notNow")}
          </Button>
        </div>
      </form>
    </Said>
  );
}
