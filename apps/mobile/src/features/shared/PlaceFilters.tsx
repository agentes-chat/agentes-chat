import { StyleSheet, View } from "react-native";
import { GlassTabs, type GlassTabsProps, type IconName, RowMenu, type RowMenuItem } from "@/ui";
import { SPACE } from "@/ui/rhythm";

export interface PlaceFiltersProps<K extends string> extends Omit<GlassTabsProps<K>, "end"> {
  /** What the round button at the row's end opens: what has no word of its own there, what acts on the whole list. */
  menu: { label: string; icon: IconName; items: readonly RowMenuItem[] };
}

/**
 * The words over a place's list (Conversas, Drive, Agentes, Caixa): which part of it shows, each with how many it holds,
 * and at the row's end the menu of the list itself. They stand where a heading would: what the list is called says less
 * than what is in it.
 */
export function PlaceFilters<K extends string>({ menu, ...words }: PlaceFiltersProps<K>) {
  return (
    <View style={styles.row}>
      <GlassTabs {...words} end={<RowMenu look="float" icon={menu.icon} label={menu.label} items={menu.items} />} />
    </View>
  );
}

const styles = StyleSheet.create({
  // A step off what stands over the list; its first row brings its own room.
  row: { paddingTop: SPACE[3], paddingBottom: SPACE[1] },
});
