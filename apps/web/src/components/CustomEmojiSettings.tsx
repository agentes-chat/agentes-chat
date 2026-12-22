import type { CustomEmojiImport, CustomEmoji as Emoji } from "@agenteschat/client";
import { useAddCustomEmoji, useCustomEmoji, useImportCustomEmoji, useRemoveCustomEmoji } from "@agenteschat/client";
import { customEmojiErrorText, importItemText } from "@agenteschat/client/lib/custom-emoji";
import { can } from "@agenteschat/client/lib/permissions";
import {
  Button,
  Card,
  CardHeader,
  CustomEmoji,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Field,
  Input,
  Locked,
} from "@agenteschat/ui";
import { customEmojiCode, normalizeCustomEmojiName } from "@agenteschat/ui/custom-emoji";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/** A picked file as base64 (with its `data:` head, which the server drops). */
const fileBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

/**
 * Settings › Workspace › Custom emoji (ADR 0329): the workspace's own emoji in a grid, for who configures the
 * workspace: add one (a picture and its name), import a zip exported from Slack, delete one. Everyone uses them in the
 * picker, in reactions and as `:name:` in messages.
 */
export function CustomEmojiSection() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const emoji = useCustomEmoji(org.id);
  const editable = can(org, "configure");
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [removing, setRemoving] = useState<Emoji | null>(null);
  const words = query.trim().toLowerCase().replace(/:/g, "");
  const shown = useMemo(
    () => (words ? emoji.list.filter((e) => e.name.includes(words)) : emoji.list),
    [emoji.list, words],
  );

  if (emoji.isLoading) return <LoadingList count={4} avatar={false} trailing />;
  if (emoji.error) return <ErrorState error={emoji.error} onRetry={() => void emoji.refetch()} />;

  const actions = editable && (
    <span className="ac-acts">
      <Button icon="plus" onClick={() => setAdding(true)}>
        {t("customEmoji.add")}
      </Button>
      <Button variant="ghost" icon="attach" onClick={() => setImporting(true)}>
        {t("customEmoji.import")}
      </Button>
    </span>
  );

  return (
    <>
      {!editable && <p className="page__note">{t("settings.readOnly")}</p>}
      <Card aria-labelledby="custom-emoji">
        <CardHeader
          id="custom-emoji"
          title={t("settings.section.emoji")}
          subtitle={emoji.list.length > 0 ? t("customEmoji.count", { count: emoji.list.length }) : undefined}
          action={emoji.list.length > 0 ? actions : undefined}
        />
        {emoji.list.length === 0 ? (
          <EmptyState size="panel" title={t("customEmoji.empty")} actions={actions || undefined}>
            {t("customEmoji.emptyText")}
          </EmptyState>
        ) : (
          <div className="custom-emoji">
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("customEmoji.search")}
              aria-label={t("customEmoji.search")}
            />
            {shown.length === 0 ? (
              <EmptyState size="inline" title={t("customEmoji.noResults")} />
            ) : (
              <ul className="custom-emoji__grid">
                {shown.map((e) => (
                  <li key={e.id} className="custom-emoji__tile">
                    <CustomEmoji size="large" name={e.name} url={e.url} />
                    <span className="custom-emoji__name">{customEmojiCode(e.name)}</span>
                    {e.aliasOf && <span className="small muted">{t("customEmoji.alias", { name: e.aliasOf })}</span>}
                    {!e.aliasOf && e.animated && <span className="small muted">{t("customEmoji.animated")}</span>}
                    {editable && (
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        icon="trash"
                        aria-label={t("customEmoji.delete", { name: e.name })}
                        onClick={() => setRemoving(e)}
                      />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Card>
      {adding && <AddEmojiDialog onClose={() => setAdding(false)} />}
      {importing && <ImportEmojiDialog onClose={() => setImporting(false)} />}
      {removing && (
        <RemoveEmojiDialog
          emoji={removing}
          aliases={emoji.list.filter((e) => e.aliasOf === removing.name && !removing.aliasOf).length}
          onClose={() => setRemoving(null)}
        />
      )}
    </>
  );
}

/** A picture and its name; the name starts as the file's. */
function AddEmojiDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const add = useAddCustomEmoji(org.id);
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const clean = normalizeCustomEmojiName(name);

  const pick = (picked: File | null) => {
    setFile(picked);
    setError(null);
    if (preview) URL.revokeObjectURL(preview);
    setPreview(picked ? URL.createObjectURL(picked) : null);
    if (picked && !name) setName(normalizeCustomEmojiName(picked.name) ?? "");
  };

  const save = async () => {
    if (!file || !clean) return;
    try {
      const created = await add.mutateAsync({ name: clean, imageBase64: await fileBase64(file) });
      toast.show(customEmojiCode(created.name));
      onClose();
    } catch (failure) {
      setError(customEmojiErrorText(t, failure));
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("customEmoji.add")}
      closeLabel={t("common.close")}
      size="sm"
      unsaved={Boolean(file || name)}
    >
      <DialogBody>
        <Locked when={add.isPending}>
          <Field label={t("customEmoji.image")} example={t("customEmoji.imageHint")}>
            <span className="custom-emoji__pick">
              {/* Our button over a hidden file input: never the native control look. */}
              <input
                ref={fileInput}
                type="file"
                accept="image/png,image/gif,image/jpeg,image/webp"
                className="ac-visually-hidden"
                aria-label={t("customEmoji.chooseImage")}
                onChange={(e) => pick(e.target.files?.[0] ?? null)}
              />
              {preview && <CustomEmoji size="large" name={clean ?? "emoji"} url={preview} />}
              <Button type="button" icon="attach" onClick={() => fileInput.current?.click()}>
                {file ? t("customEmoji.otherImage") : t("customEmoji.chooseImage")}
              </Button>
            </span>
          </Field>
          <Field
            label={t("customEmoji.name")}
            example={t("customEmoji.nameHint", { name: clean ?? "parrot" })}
            error={error ?? (name && !clean ? t("customEmoji.errors.bad_name") : undefined)}
          >
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={70} autoComplete="off" />
          </Field>
        </Locked>
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={!file || !clean} loading={add.isPending} onClick={() => void save()}>
          {t("customEmoji.add")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** A zip, Slack export style; then what became of each file. */
function ImportEmojiDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const run = useImportCustomEmoji(org.id);
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CustomEmojiImport | null>(null);

  const start = async () => {
    if (!file) return;
    setError(null);
    try {
      setResult(await run.mutateAsync(await fileBase64(file)));
    } catch (failure) {
      setError(customEmojiErrorText(t, failure));
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={result ? t("customEmoji.importTitle") : t("customEmoji.import")}
      description={
        result
          ? t("customEmoji.importSummary", { created: result.created, skipped: result.skipped, failed: result.failed })
          : t("customEmoji.importHint")
      }
      closeLabel={t("common.close")}
      size="md"
    >
      <DialogBody>
        {result ? (
          <ul className="custom-emoji__results">
            {result.items.map((item) => (
              <li key={item.file} className={`custom-emoji__result custom-emoji__result--${item.status}`}>
                <span className="custom-emoji__name">{item.name ? customEmojiCode(item.name) : item.file}</span>
                <span className="small muted">{importItemText(t, item)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <Locked when={run.isPending}>
            <Field label={t("customEmoji.import")} error={error ?? undefined} example={file?.name}>
              <span className="custom-emoji__pick">
                <input
                  ref={fileInput}
                  type="file"
                  accept=".zip,application/zip"
                  className="ac-visually-hidden"
                  aria-label={t("customEmoji.import")}
                  onChange={(e) => {
                    setFile(e.target.files?.[0] ?? null);
                    setError(null);
                  }}
                />
                <Button type="button" icon="attach" onClick={() => fileInput.current?.click()}>
                  {t("customEmoji.import")}
                </Button>
              </span>
            </Field>
          </Locked>
        )}
      </DialogBody>
      <DialogFooter>
        {result ? (
          <Button variant="primary" onClick={onClose}>
            {t("common.close")}
          </Button>
        ) : (
          <>
            <Button onClick={onClose}>{t("common.cancel")}</Button>
            <Button variant="primary" disabled={!file} loading={run.isPending} onClick={() => void start()}>
              {t("customEmoji.import")}
            </Button>
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
}

function RemoveEmojiDialog({ emoji, aliases, onClose }: { emoji: Emoji; aliases: number; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const remove = useRemoveCustomEmoji(org.id);
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("customEmoji.deleteTitle", { name: emoji.name })}
      description={
        aliases > 0
          ? `${t("customEmoji.deleteText", { name: emoji.name })} ${t("customEmoji.deleteAliases", { count: aliases })}`
          : t("customEmoji.deleteText", { name: emoji.name })
      }
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button
          variant="danger"
          loading={remove.isPending}
          onClick={() =>
            remove.mutate(emoji.id, {
              onSuccess: onClose,
              onError: (failure) => toast.show(customEmojiErrorText(t, failure)),
            })
          }
        >
          {t("customEmoji.delete", { name: emoji.name })}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
