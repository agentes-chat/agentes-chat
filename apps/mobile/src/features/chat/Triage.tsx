import type { Triage, TriageRow } from "@agenteschat/client/lib/triage";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, IconButton, Sheet, Text } from "@/ui";
import { chooseAction } from "../settings/parts";

const styles = StyleSheet.create({
  bar: { paddingHorizontal: 16, paddingVertical: 8 },
  row: { flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" },
});
export function QuickActions({ triage: b, row }: { triage: Triage; row?: TriageRow }) {
  const { t } = useTranslation();
  const count = b.selected.length;
  const checked = row && b.selected.some((r) => r.m.id === row.m.id);
  return (
    <>
      {!row && !!b.failure && (
        <Text style={styles.bar} tone="danger">
          {b.failure}
        </Text>
      )}
      {(row || count > 0) && (
        <View style={[styles.row, !row && styles.bar]}>
          {row ? (
            <IconButton
              small
              disabled={b.locked}
              icon={checked ? "checkc" : "circle"}
              label={t("drive.select", { title: row.p.title })}
              onPress={() => b.toggle(row.m.id)}
            />
          ) : (
            <>
              <Text variant="label">{t("drive.selected", { count })}</Text>
              {count < b.total && (
                <Button variant="text" size="sm" label={t("drive.selectAll", { count: b.total })} onPress={b.all} />
              )}
              <IconButton icon="x" label={t("drive.clearSelection")} onPress={b.clear} />
            </>
          )}
          {b.controls(row).map((c) => (
            <Button
              key={c.key}
              variant="secondary"
              size="sm"
              wrap
              disabled={c.disabled}
              label={`${c.current} ▾`}
              onPress={() =>
                chooseAction(
                  c.label,
                  c.options.map((o) => ({ label: (o.value === c.value ? "✓ " : "") + o.label, onPress: o.run })),
                  t("common.cancel"),
                )
              }
            />
          ))}
        </View>
      )}
      {!row && b.review && (
        <Sheet
          open
          onClose={b.cancel}
          header={
            <Text style={styles.bar} variant="cardTitle">
              {t("forum.confirm")}
            </Text>
          }
        >
          <View style={{ gap: 12 }}>
            <Text>{b.review.description}</Text>
            <Button variant="primary" disabled={b.invalid || b.locked} label={t("forum.resolve")} onPress={b.confirm} />
            <Button variant="text" label={t("common.cancel")} onPress={b.cancel} />
          </View>
        </Sheet>
      )}
    </>
  );
}
