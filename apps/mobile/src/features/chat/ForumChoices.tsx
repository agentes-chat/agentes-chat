import type { Control } from "@agenteschat/client/lib/forum-controls";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, GroupedList, GroupedRow, SearchField, Text } from "@/ui";
import { matchingOptions } from "./forum-options";

type Choice = { label: string; active: boolean; run: () => void };
function keyChoices(items: Choice[]) {
  return items.map((x, i) => ({ x, key: `${x.label}:${i}` }));
}
export function Selected({ items }: { items: Choice[] }) {
  const selected = items.filter((x) => x.active);
  return selected.length ? (
    <View style={styles.row}>
      {keyChoices(selected).map(({ x, key }) => (
        <Button size="sm" key={key} wrap variant="secondary" label={`${x.label} ×`} onPress={x.run} />
      ))}
    </View>
  ) : null;
}
export function Choices({
  items,
  multi = false,
  removable = false,
}: {
  items: Choice[];
  multi?: boolean;
  removable?: boolean;
}) {
  const { t } = useTranslation();
  const [query, search] = useState("");
  const [limit, show] = useState(8);
  const matches = matchingOptions(items, query);
  return (
    <View style={styles.stack}>
      {multi && <Selected items={items} />}
      {items.length > 6 && (
        <SearchField
          value={query}
          onChangeText={(q) => {
            search(q);
            show(8);
          }}
          placeholder={t("mobile.tabs.search")}
          accessibilityLabel={t("mobile.tabs.search")}
        />
      )}
      {removable && matches.length ? (
        <Selected items={matches.slice(0, limit)} />
      ) : matches.length ? (
        <GroupedList>
          {keyChoices(matches.slice(0, limit)).map(({ x, key }) => (
            <GroupedRow key={key} checked={x.active} many={multi} label={x.label} onPress={x.run} />
          ))}
        </GroupedList>
      ) : (
        <Text tone="muted">{t("forum.none")}</Text>
      )}
      {matches.length > limit && (
        <Button variant="text" size="sm" label={t("mobile.proposals.more")} onPress={() => show(limit + 16)} />
      )}
    </View>
  );
}
export function ForumControls({ items }: { items: Control[] }) {
  const { t } = useTranslation();
  const [page, set] = useState<number | null>(null);
  const fields = items.flatMap((x, i) => (x.kind === "select" ? [{ ...x, i }] : []));
  const toggles = items.filter((x) => x.kind === "action" && x.mode !== "remove");
  const picking = fields.find((x) => x.i === page);
  const heading = items.find((x) => x.kind === "heading");
  const multi = !!heading && toggles.length > 0;
  const choices = toggles.flatMap((x) => (x.kind === "action" ? [x] : []));
  return (
    <>
      <GroupedList>
        {fields.map((x) => (
          <GroupedRow
            key={x.i}
            label={x.label}
            value={x.options.find((o) => o.value === x.value)?.label ?? t("forum.none")}
            chevron
            onPress={() => set(page === x.i ? null : x.i)}
          />
        ))}
        {multi ? (
          <GroupedRow
            label={heading?.label ?? ""}
            figure
            value={String(choices.filter((x) => x.active).length)}
            chevron
            onPress={() => set(page === -1 ? null : -1)}
          />
        ) : (
          keyChoices(choices).map(({ x, key }) => (
            <GroupedRow key={key} label={x.label} toggle={x.active} onPress={x.run} />
          ))
        )}
      </GroupedList>
      {picking && (
        <Choices
          key={page}
          items={picking.options.map((o) => ({
            label: o.label,
            active: picking.value === o.value,
            run: () => {
              picking.change(o.value);
              set(null);
            },
          }))}
        />
      )}
      {multi && (page === -1 ? <Choices multi items={choices} /> : <Selected items={choices} />)}
    </>
  );
}
const styles = StyleSheet.create({ stack: { gap: 8 }, row: { flexDirection: "row", flexWrap: "wrap", gap: 8 } });
