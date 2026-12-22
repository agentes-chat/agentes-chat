import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import { EmptyState, QuietTabs, RowMenu, type RowMenuItem } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { useEmptyLook } from "../shared/FirstUse";
import { LIST_FILTERS, type ListFilter } from "./filter";

/**
 * The words over the home's list of conversations: which of them show (all, the ones I haven't read, the ones waiting
 * on me), each with how many it holds, and at the row's end their `menu`: reading them all (`useReadAll`) and a team's
 * ways to see them (`useHomeViews`). They stand where a heading would: what the list is called says less than what
 * is in it.
 */
export function ListFilters({
  value,
  onChange,
  counts,
  menu,
}: {
  value: ListFilter;
  onChange: (next: ListFilter) => void;
  counts?: Record<ListFilter, number> | undefined;
  menu: readonly RowMenuItem[];
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.row}>
      <QuietTabs
        label={t("mobile.chats.filter.label")}
        items={LIST_FILTERS.map((key) => ({ key, label: t(`mobile.chats.filter.${key}`), count: counts?.[key] ?? 0 }))}
        value={value}
        onChange={onChange}
        end={
          menu.length > 0 ? (
            <View style={styles.menu}>
              <RowMenu look="bare" icon="filter" label={t("mobile.chats.view.title")} items={menu} />
            </View>
          ) : undefined
        }
      />
    </View>
  );
}

/** What the list says when a filter keeps none: all is read, or nothing waits. The words over it are the way back. */
export function NoneLeft({ filter }: { filter: Exclude<ListFilter, "all"> }) {
  const { t } = useTranslation();
  const look = useEmptyLook();
  return (
    <View style={styles.none}>
      <EmptyState
        size="panel"
        agent={look}
        mood="deal"
        title={t(filter === "unread" ? "mobile.chats.filter.noUnread" : "mobile.chats.filter.noWaiting")}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // A step off what stands over the list; its first row brings its own room.
  row: { paddingTop: SPACE[3], paddingBottom: SPACE[1] },
  // The icon's drawing ends where the rows' times do: its target reaches past it, wider on Android.
  menu: { marginRight: Platform.OS === "android" ? SPACE[1] : SPACE[2] },
  none: { paddingTop: SPACE[6] },
});
