import { type RecentSignIn, useMe, useSignIns, useSignOutOthers } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { signInLine, signInPlace, signInProgram, signInWhen } from "@agenteschat/client/lib/sign-ins";
import { anyFlagSvg } from "@agenteschat/ui/brand/all-flags";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type LayoutChangeEvent, StyleSheet, useWindowDimensions, View } from "react-native";
import { SvgXml } from "react-native-svg";
import { useOrg } from "@/providers/org";
import {
  Button,
  CHROME_MAX_SCALE,
  FACT_MARK,
  Fact,
  Facts,
  GroupedFooter,
  GroupedList,
  GroupedRow,
  Icon,
  RowPressable,
  SheetFoot,
  SheetTitle,
  SkeletonList,
  Text,
  textLineOf,
  useFontScale,
  useTheme,
  useToast,
} from "@/ui";
import { GROUPED_ROW, SPACE } from "@/ui/rhythm";
import { HIDDEN } from "@/ui/WordCutText";
import { openWebPath } from "../links/open-web";
import { LoadFailed } from "../shared/FirstUse";
import { useCopyText } from "../shared/parts";
import { SheetHostProvider, useSheet } from "../shared/SheetHost";
import { Page } from "./parts";

/** The widest of a column's cells, so the list's times and flags start on one line: a row can't see the others'. */
function useColumn() {
  const [minWidth, setMinWidth] = useState(0);
  const onLayout = (e: LayoutChangeEvent) => {
    const { width } = e.nativeEvent.layout;
    setMinWidth((was) => Math.max(was, Math.ceil(width)));
  };
  return { onLayout, style: { minWidth } };
}
type Column = ReturnType<typeof useColumn>;

/** A row's flag: its column's width where the addresses gave theirs to the names. */
const FLAG = 18;

const Flag = ({ country, width }: { country: string | null; width: number }) => {
  const { colors } = useTheme();
  const xml = anyFlagSvg(country);
  return xml ? (
    <View style={[styles.flag, { borderColor: colors.line2 }]}>
      <SvgXml xml={xml} width={width} height={(width * 2) / 3} />
    </View>
  ) : null;
};

/**
 * One sign-in, one line at any width, with the day alone: its time would cost the device its name, as an address would
 * where the name has no room beside it (`onCut`, then `flagOnly` for the whole list). What the line doesn't say, or
 * says short, is in the tray a tap opens.
 */
function SignInRow({
  signIn: s,
  when: whenColumn,
  from,
  flagOnly,
  onCut,
}: {
  signIn: RecentSignIn;
  when: Column;
  from: Column;
  flagOnly: boolean;
  onCut: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const fontScale = useFontScale();
  const sheet = useSheet();
  const { icon, words, day, address } = signInLine(t, i18n.language, s);
  const here = s.current ? t("signIns.recent.here") : null;
  const widths = useRef({ name: 0, room: 0 });
  const measured = (part: "name" | "room") => (e: LayoutChangeEvent) => {
    widths.current[part] = e.nativeEvent.layout.width;
    const { name, room } = widths.current;
    if (room > 0 && name > room) onCut();
  };
  return (
    <RowPressable
      style={styles.row}
      accessibilityRole="button"
      accessibilityLabel={[signInProgram(t, s), here, signInWhen(t, i18n.language, s), signInPlace(s)]
        .filter(Boolean)
        .join(", ")}
      onPress={() => sheet.open(<SignInTray signIn={s} />)}
    >
      <Icon name={icon === "phone" ? "phone" : "computerLaptop"} size={18} color={colors.ink2} />
      {/* The words after the name wrap whole under the row's one line, out of sight, the least telling ones first. */}
      <View style={[styles.words, { height: textLineOf("subhead", fontScale).height }]} onLayout={measured("room")}>
        <View style={styles.measure} {...HIDDEN}>
          <Text variant="subhead" numberOfLines={1} onLayout={measured("name")}>
            {words[0]}
          </Text>
        </View>
        <Text variant="subhead" numberOfLines={1}>
          {words[0]}
        </Text>
        {words.slice(1).map((word) => (
          <Text key={word} variant="subhead" tone="muted" numberOfLines={1}>
            {` · ${word}`}
          </Text>
        ))}
      </View>
      <View {...whenColumn}>
        <Text variant="footnote" tone="muted" numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
          {here ?? day}
        </Text>
      </View>
      <View {...from} style={[styles.from, from.style]}>
        <Flag country={s.country} width={FLAG} />
        {address && !flagOnly ? (
          <Text variant="footnote" tone="muted" numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
            {address}
          </Text>
        ) : null}
      </View>
    </RowPressable>
  );
}

/** A sign-in whole: its time and way, its country by name and its address, to copy. */
function SignInTray({ signIn: s }: { signIn: RecentSignIn }) {
  const { t, i18n } = useTranslation();
  const copyText = useCopyText();
  const place = signInPlace(s);
  const { address } = s;
  return (
    <>
      <SheetTitle title={signInProgram(t, s)} {...(s.current ? { subtitle: t("signIns.recent.here") } : {})} />
      <Facts>
        <Fact icon="clock" label={signInWhen(t, i18n.language, s)} />
        {place ? (
          anyFlagSvg(s.country) ? (
            <Fact
              mark={
                <View style={styles.factFlag}>
                  <Flag country={s.country} width={FACT_MARK} />
                </View>
              }
              label={place}
            />
          ) : (
            <Fact icon="globe" label={place} />
          )
        ) : null}
      </Facts>
      {address ? (
        <SheetFoot>
          <Button
            variant="secondary"
            wide
            label={t("agentEmail.copy")}
            onPress={() => copyText(address, t("agentEmail.copied"))}
          />
        </SheetFoot>
      ) : null}
    </>
  );
}

/**
 * My last sign-ins, pushed from Conta (ADR 0353): each with its browser or app, how and from where, and under them the
 * two ways out for one that wasn't mine. A new password is set on the web, as adding one is.
 */
export function RecentSignInsPage() {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const toast = useToast();
  const list = useSignIns();
  const others = useSignOutOthers();
  const hasPassword = useMe().data?.user.hasPassword !== false;
  const refused = list.data?.refused ?? 0;
  const when = useColumn();
  const from = useColumn();
  const { width } = useWindowDimensions();
  const [cutAt, setCutAt] = useState(0);
  const flagOnly = cutAt === width;
  const flags = list.data?.recent?.some((s) => anyFlagSvg(s.country));
  return (
    <SheetHostProvider>
      <Page
        title={t("signIns.recent.title")}
        onRefresh={() => list.refetch()}
        footer={
          <Button
            variant="primary"
            wide
            label={t("signIns.recent.signOutOthers")}
            loading={others.isPending}
            onPress={() =>
              others.mutate(undefined, {
                onSuccess: () => toast({ title: t("signIns.recent.signedOutOthers") }),
                onError: (error) => toast({ title: errorText(t, error), icon: "x" }),
              })
            }
          />
        }
      >
        <View style={{ paddingTop: SPACE[4] }}>
          {list.isError && !list.data ? (
            <LoadFailed onRetry={() => void list.refetch()} />
          ) : !list.data ? (
            <SkeletonList rows={3} />
          ) : (
            <GroupedList>
              {(list.data.recent ?? []).map((s) => (
                <SignInRow
                  key={`${s.at} ${s.client} ${s.program} ${s.address}`}
                  signIn={s}
                  when={when}
                  from={flagOnly ? { ...from, style: { minWidth: flags ? FLAG : 0 } } : from}
                  flagOnly={flagOnly}
                  onCut={() => setCutAt(width)}
                />
              ))}
            </GroupedList>
          )}
          {refused > 0 ? <GroupedFooter>{t("signIns.recent.refused", { count: refused })}</GroupedFooter> : null}
          <GroupedFooter>{t("signIns.recent.notYou")}</GroupedFooter>
          <View style={{ paddingTop: SPACE[6] }}>
            <GroupedList>
              <GroupedRow
                icon="lock"
                label={t(hasPassword ? "shell.newPassword" : "shell.addPassword")}
                chevron
                onPress={() => openWebPath(`/org/${orgId}?account=password`)}
              />
            </GroupedList>
          </View>
        </View>
      </Page>
    </SheetHostProvider>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[2],
    minHeight: GROUPED_ROW.minHeight,
    paddingHorizontal: GROUPED_ROW.padX,
  },
  words: { flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", overflow: "hidden" },
  measure: { position: "absolute", top: 0, left: 0, width: 4000, alignItems: "flex-start", opacity: 0 },
  from: { flexDirection: "row", alignItems: "center", gap: SPACE[1] },
  factFlag: { height: FACT_MARK, justifyContent: "center" },
  flag: { borderRadius: 2, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
});
