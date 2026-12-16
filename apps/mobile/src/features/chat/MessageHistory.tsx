import { type Message, messageEditFiles, receiptGroups, useApi, useMessageHistory } from "@agenteschat/client";
import { saveErrorText } from "@agenteschat/client/lib/errors";
import * as DocumentPicker from "expo-document-picker";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { Button, GroupedList, GroupedRow, Text } from "@/ui";
import { uploadPart } from "../files/upload-part";
import { useOrgId } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { useSheet } from "../shared/SheetHost";
import { TextArea } from "../shared/TextArea";

export function HistorySheet({ message, editing }: { message: Message; editing: boolean }) {
  const api = useApi();
  const orgId = useOrgId();
  const sheet = useSheet();
  const { t, i18n } = useTranslation();
  const [body, setBody] = useState(message.body);
  const [notify, setNotify] = useState(false);
  const [files, setFiles] = useState(() => messageEditFiles(message));
  const [upload, setUpload] = useState<"idle" | "busy" | "error">("idle");
  const { history, edit } = useMessageHistory(orgId, message, !editing);
  const time = (at: string) => new Date(at).toLocaleString(i18n.language);
  const busy = edit.isPending || upload === "busy";
  const attach = async () => {
    setUpload("busy");
    try {
      const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false });
      const file = picked.assets?.[0];
      if (file) {
        const saved = await api.artifacts.upload(
          orgId,
          uploadPart({ name: file.name, uri: file.uri, type: file.mimeType ?? "application/octet-stream" }),
          { channelId: message.channelId, ...(message.threadId ? { threadId: message.threadId } : {}) },
        );
        setFiles((list) => [...list, { id: saved.id, title: saved.title }]);
      }
      setUpload("idle");
    } catch {
      setUpload("error");
    }
  };
  return (
    <View style={{ gap: 12 }}>
      <SheetTitle title={t(editing ? "messageHistory.edit" : "messageHistory.info")} />
      {editing ? (
        <>
          <TextArea accessibilityLabel={t("messageHistory.edit")} value={body} onChangeText={setBody} />
          {files.map((file) => (
            <Button
              variant="secondary"
              key={file.id}
              label={`${t("messageHistory.remove")} · ${file.title}`}
              disabled={busy}
              onPress={() => setFiles((items) => items.filter((f) => f.id !== file.id))}
            />
          ))}
          {files.length < 10 && (
            <Button label={t("messageHistory.attach")} variant="ghost" disabled={busy} onPress={() => void attach()} />
          )}
          <GroupedList>
            <GroupedRow label={t("messageHistory.notify")} toggle={notify} onPress={() => setNotify(!notify)} />
          </GroupedList>
          {edit.isError || upload === "error" ? (
            <Text>{edit.isError ? saveErrorText(t, edit.error) : t("messageHistory.error")}</Text>
          ) : null}
          <Button
            variant="primary"
            wide
            label={t("common.save")}
            loading={edit.isPending}
            disabled={busy || (!body.trim() && !files.length)}
            onPress={() =>
              edit.mutate({ body, notify, attachments: files.map((f) => f.id) }, { onSuccess: () => sheet.close() })
            }
          />
          <Button variant="ghost" label={t("common.cancel")} disabled={busy} onPress={() => sheet.close()} />
        </>
      ) : history.isError ? (
        <Text>{t("messageHistory.load")}</Text>
      ) : history.data?.versions.length ? (
        history.data.versions.map((v) => (
          <View style={{ gap: 8 }} key={v.version}>
            <Text variant="title">{t("messageHistory.version")}</Text>
            <Text variant="small" tone="muted">
              {time(v.version)}
            </Text>
            {v.body !== null ? <Text>{v.body}</Text> : null}
            {v.attachments.length > 0 ? (
              <Text>
                {t("messageHistory.files")} · {v.attachments.length}
              </Text>
            ) : null}
            {v.readers.length === 0 ? (
              <Text tone="muted">{t("messageHistory.unknown")}</Text>
            ) : (
              receiptGroups(v.readers, v.version, i18n.language).map(({ status, rows }) => (
                <View key={status} style={{ gap: 4, marginTop: 8 }}>
                  <Text variant="small" tone="muted" accessibilityRole="header">
                    {t(`messageHistory.${status}`)} · {rows.length}
                  </Text>
                  <GroupedList>
                    {rows.map((r) => (
                      <GroupedRow key={r.userId} label={r.name} labelLines={0} value={r.time} figure />
                    ))}
                  </GroupedList>
                </View>
              ))
            )}
          </View>
        ))
      ) : history.isPending ? null : (
        <Text>{t("messageHistory.unknown")}</Text>
      )}
    </View>
  );
}
