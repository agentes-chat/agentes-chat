import { type DriveLinkTarget, useDriveLink } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { Button, Dialog, DialogBody, Icon, Input, Select, Skeleton, SkeletonGroup } from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { copyText } from "@/lib/context-menu";
import { useToast } from "@/lib/toast";
import "./public-link.css";

/** Publishing is a separate action. Saving the workspace access list never publishes anything. */
export function PublicLink({ target }: { target: DriveLinkTarget }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const [duration, setDuration] = useState("60");
  const { inspection, change } = useDriveLink(org.id, target);
  const data = inspection.data;
  const link = data?.link;
  const pending = change.isPending;
  const minutes = Number(duration);
  const error = (e: unknown) =>
    toast.show(
      (e as { status?: number })?.status === 409 ? t("publicLink.review") : errorText(t, e, i18n.language),
      "error",
    );
  const save = () => {
    if (!data) return;
    change.mutate(
      link ? { kind: "change", id: link.id, minutes } : { kind: "publish", snapshot: data.snapshot, minutes },
      {
        onSuccess: () => toast.show(t(link ? "publicLink.changed" : "publicLink.created"), "success"),
        onError: error,
      },
    );
  };
  return (
    <section
      className={target.artifactId ? "public-link public-link--file" : "public-link"}
      aria-label={t("publicLink.title")}
    >
      <div className="public-link__heading">
        <Icon name="globe" size={20} />
        <strong>{t("publicLink.title")}</strong>
      </div>
      <p>{t(target.artifactId ? "publicLink.file" : "publicLink.files")}</p>
      {inspection.isError ? (
        <div role="alert">
          {t("publicLink.failed")}{" "}
          <Button variant="link" onClick={() => void inspection.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : !data ? (
        <SkeletonGroup label={t("publicLink.loading")}>
          <Skeleton height={32} />
        </SkeletonGroup>
      ) : (
        <>
          {link ? (
            <>
              <div className="public-link__address">
                <Input
                  dir="ltr"
                  readOnly
                  value={link.url}
                  aria-label={t("publicLink.title")}
                  onFocus={(event) => event.currentTarget.select()}
                />
                <Button
                  iconOnly
                  icon="copy"
                  aria-label={t("publicLink.copy")}
                  title={t("publicLink.copy")}
                  onClick={() => void copyText(link.url, () => toast.show(t("share.copied")))}
                />
              </div>
              <div className="public-link__heading">
                <Icon name="clock" size={16} />
                {t("publicLink.expiry", {
                  when: new Date(link.expiresAt).toLocaleString(i18n.language, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }),
                })}
              </div>
            </>
          ) : (
            !target.artifactId && (
              <strong>{data.count ? t("publicLink.countLabel", { total: data.count }) : t("publicLink.empty")}</strong>
            )
          )}
          {(link || data.count > 0) && (
            <div className="public-link__actions">
              <Select
                size="sm"
                aria-label={t("publicLink.duration")}
                value={duration}
                onValueChange={setDuration}
                disabled={pending}
                options={[
                  { value: "60", label: t("publicLink.hour") },
                  { value: "1440", label: t("publicLink.day") },
                  { value: "10080", label: t("publicLink.week") },
                ]}
              />
              <Button
                size="sm"
                onClick={save}
                disabled={pending || inspection.isFetching}
                loading={pending && change.variables?.kind !== "revoke"}
              >
                {t(link ? "publicLink.change" : "publicLink.create")}
              </Button>
              {link && (
                <Button
                  size="sm"
                  variant="danger"
                  disabled={pending}
                  loading={pending && change.variables?.kind === "revoke"}
                  onClick={() =>
                    change.mutate(
                      { kind: "revoke", id: link.id },
                      { onSuccess: () => toast.show(t("publicLink.revoked"), "success"), onError: error },
                    )
                  }
                >
                  {t("publicLink.revoke")}
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function ShareDriveDialog({
  folder,
  onClose,
}: {
  folder: { id: string; name: string } | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      title={t("share.title", { name: folder?.name ?? t("drive.title") })}
      onOpenChange={(open) => !open && onClose()}
      closeLabel={t("common.close")}
    >
      <DialogBody>
        <PublicLink target={folder ? { folderId: folder.id } : {}} />
      </DialogBody>
    </Dialog>
  );
}
