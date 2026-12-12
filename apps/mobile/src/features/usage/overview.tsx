import type { UsageOutlook, UsageOverview, UsageOverviewPeriod } from "@agenteschat/client";
import { formatPercent, formatTokensShort } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { USAGE_PERIODS } from "@agenteschat/client/lib/person-usage";
import { accountName } from "@agenteschat/client/lib/plan-usage";
import { planName } from "@agenteschat/client/lib/plans";
import {
  accountLine,
  burnLabels,
  burnTicks,
  cacheShare,
  costLine,
  dayAxis,
  niceStep,
  OTHER_MODELS,
  type OverviewList,
  type OverviewPart,
  outlookWords,
  overviewDays,
  overviewLists,
  overviewMatches,
  partLine,
  totalLine,
  totalUnit,
  usdText,
} from "@agenteschat/client/lib/usage-overview";
import { gradientOf } from "@agenteschat/ui/agent/engine";
import {
  areaCells,
  areaClip,
  chartAreaTones,
  chartInk,
  chartSlices,
  lineTops,
  smoothPath,
} from "@agenteschat/ui/sky/chart";
import { Canvas, DashPathEffect, Group, Path, Rect, Skia } from "@shopify/react-native-skia";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  LineIcon,
  ProviderLogo,
  SearchField,
  SHEET_X,
  Sheet,
  SheetBar,
  Text,
  useTheme,
} from "@/ui";
import { openConnectAi } from "../ai/NoAiCard";
import { CellImage } from "../dashboards/cell-image";
import { AgentFace } from "../shared/Face";
import { NoResults } from "../shared/FirstUse";
import { useColors, useDirectory } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { pickOne } from "../shared/PickerSheet";
import { AXIS_CAPTION_HEIGHT, Meter, PlanMeter, Swatch, UsageCard, UsageDays } from "./parts";

/*
 * Uso's overview on the phone (ADR 0296), as the web's `UsageOverview`: whether the agents' AI lasts until it renews,
 * with its window so far and at this pace; the other accounts in use; then how much was used in a period (picked from
 * the app's picker), by day and model, by model and agent, and by kind of token. The words are the shared
 * `@agenteschat/client/lib/usage-overview`.
 */

const BURN_H = 140;
/** The chart's top, over the limit, so a line reaching it still shows above it (percent). */
const CEIL = 112;
const PAD_TOP = 16;
/** Where the limit's line runs. */
const LIMIT_Y = PAD_TOP + (1 - 100 / CEIL) * (BURN_H - PAD_TOP);

/** The answer and its chart, the other accounts, how much was used: one card each. */
export function UsageOverviewCards({
  view,
  period,
  onPeriod,
}: {
  view: UsageOverview;
  period: UsageOverviewPeriod;
  onPeriod: (p: UsageOverviewPeriod) => void;
}) {
  return (
    <>
      {view.outlook ? <OutlookCard view={view} outlook={view.outlook} /> : null}
      {view.accounts.length > 0 || view.api ? <OtherAccounts view={view} /> : null}
      <UsedCard view={view} period={period} onPeriod={onPeriod} />
    </>
  );
}

function OutlookCard({ view, outlook }: { view: UsageOverview; outlook: UsageOutlook }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const c = useColors();
  const words = outlookWords(t, i18n.language, outlook, 1 + view.accounts.length);
  const connects =
    words.short && outlook.kind === "plan" && (can(org, "manage_credentials") || can(org, "create_agents"));
  return (
    <UsageCard>
      <View style={styles.answer}>
        <Text variant="footnote" style={[styles.bold, { color: words.short ? c.warn : c.ok }]}>
          {words.state}
        </Text>
        <Text variant="title3" tone="ink" accessibilityRole="header">
          {words.verdict}
        </Text>
        {words.why.length > 0 ? (
          <Text variant="small" tone="muted">
            {words.why.join(" ")}
          </Text>
        ) : null}
        {connects ? (
          <View style={styles.start}>
            <Button
              variant="secondary"
              size="sm"
              icon="plus"
              label={t("usageOverview.connect")}
              onPress={() => openConnectAi()}
            />
          </View>
        ) : null}
      </View>
      <BurnChart outlook={outlook} />
    </UsageCard>
  );
}

/** The window so far (its dithered area and line), on at this pace (dashed) to the limit or to when it renews. */
function BurnChart({ outlook }: { outlook: UsageOutlook }) {
  const { t, i18n } = useTranslation();
  const { scheme } = useTheme();
  const c = useColors();
  const dark = scheme === "dark";
  const [width, setWidth] = useState(0);
  const start = Date.parse(outlook.start);
  const end = Date.parse(outlook.end);
  const span = Math.max(1, end - start);
  const x = (at: number) => ((at - start) / span) * width;
  const y = (p: number) => PAD_TOP + (1 - Math.min(p, CEIL) / CEIL) * (BURN_H - PAD_TOP);
  const points = useMemo(
    () =>
      width > 10
        ? outlook.points.map((p): [number, number] => [
            ((Date.parse(p.at) - start) / span) * width,
            PAD_TOP + (1 - Math.min(p.percent, CEIL) / CEIL) * (BURN_H - PAD_TOP),
          ])
        : [],
    [outlook.points, start, span, width],
  );
  const stroke = useMemo(() => (points.length > 1 ? Skia.Path.MakeFromSVGString(smoothPath(points)) : null), [points]);
  const clip = useMemo(
    () => (points.length > 1 ? Skia.Path.MakeFromSVGString(areaClip(points, width, BURN_H)) : null),
    [points, width],
  );
  const area = useMemo(
    () => (points.length > 1 ? areaCells(width, BURN_H, lineTops(points, width)) : new Uint8Array(0)),
    [points, width],
  );
  const [near, far] = chartAreaTones("sky", dark);
  const tones = useMemo(() => [null, near, far], [near, far]);
  const ink = chartInk("sky", dark);
  const now = points.at(-1);
  const full = outlook.full ? Date.parse(outlook.full) : null;
  const ahead: [number, number] = full ? [x(full), y(100)] : [x(end), y(outlook.ends)];
  const short = full !== null;
  const [aheadX, aheadY] = ahead;
  // Straight lines as SVG path text: Skia parses them, nothing to build.
  const dashed = now ? `M${now[0]},${now[1]} L${aheadX},${aheadY}` : null;
  const limit = `M0,${LIMIT_Y} L${width},${LIMIT_Y}`;
  const ticks = burnTicks(i18n.language, outlook);
  const labels = burnLabels(t, i18n.language, outlook);
  const name = outlook.account ? accountName(t, outlook.account) : null;
  return (
    <View>
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={`${name ? t("usageOverview.chart.label", { name }) : t("usageOverview.chart.apiLabel")}: ${labels.now}, ${labels.end}`}
        onLayout={(e) => setWidth(Math.floor(e.nativeEvent.layout.width))}
        style={{ height: BURN_H }}
      >
        {width > 10 && now && stroke ? (
          <Canvas style={{ width, height: BURN_H }}>
            {ticks.map((tick) => (
              <Rect
                key={tick.at}
                x={Math.round(x(tick.at))}
                y={PAD_TOP}
                width={1}
                height={BURN_H - PAD_TOP}
                color={c.line}
              />
            ))}
            <Rect x={0} y={BURN_H - 1} width={width} height={1} color={c.line} />
            <Group clip={clip ?? undefined}>
              <CellImage cells={area} cols={width} rows={BURN_H} tones={tones} />
            </Group>
            <Path path={limit} color={short ? c.danger : c.faint} style="stroke" strokeWidth={1}>
              <DashPathEffect intervals={[4, 4]} />
            </Path>
            {dashed ? (
              <Path path={dashed} color={c.muted} style="stroke" strokeWidth={1.5} strokeCap="round">
                <DashPathEffect intervals={[3, 4]} />
              </Path>
            ) : null}
            <Path path={stroke} color={ink} style="stroke" strokeWidth={1.75} strokeCap="round" />
            <Rect x={now[0] - 4} y={now[1] - 4} width={8} height={8} color={ink} />
            <Rect x={ahead[0] - 4} y={ahead[1] - 4} width={8} height={8} color={short ? c.danger : c.ink2} />
          </Canvas>
        ) : null}
        {width > 10 ? (
          <>
            <Text
              variant="caption"
              style={[styles.tag, { top: LIMIT_Y - 18, color: short ? c.danger : c.faint }]}
              importantForAccessibility="no"
            >
              {labels.limit}
            </Text>
            {now ? (
              <Text
                variant="caption"
                tone="ink"
                style={[styles.mark, styles.bold, { top: now[1] - 22, right: width - now[0] + 8 }]}
                importantForAccessibility="no"
              >
                {labels.now}
              </Text>
            ) : null}
            <Text
              variant="caption"
              style={[
                styles.mark,
                styles.bold,
                { top: ahead[1] - 24, color: short ? c.danger : c.ink2 },
                ahead[0] > width - 70 ? { right: 0 } : { left: ahead[0] - 30 },
              ]}
              importantForAccessibility="no"
            >
              {labels.end}
            </Text>
          </>
        ) : null}
      </View>
      <View style={styles.axis} importantForAccessibility="no-hide-descendants">
        {width > 10
          ? ticks.map((tick, i) => {
              const next = ticks[i + 1]?.at ?? end;
              const mid = tick.center ? (tick.at + next) / 2 : tick.at;
              return (
                <Text
                  key={tick.at}
                  variant="caption"
                  tone="faint"
                  numberOfLines={1}
                  style={[
                    styles.axisLabel,
                    !tick.center && i === 0 ? { left: 0, textAlign: "left" } : { left: x(mid) - 24 },
                  ]}
                >
                  {tick.label}
                </Text>
              );
            })
          : null}
      </View>
    </View>
  );
}

function OtherAccounts({ view }: { view: UsageOverview }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const locale = i18n.language;
  const api = view.api;
  const apiLine = api ? accountLine(t, api.agents) : null;
  return (
    <UsageCard icon="sparkle" title={t("usageOverview.others")}>
      <View style={styles.rows}>
        {view.accounts.map(({ account, usage, agents }) => {
          const sub = [account.plan ? planName(account.plan) : null, accountLine(t, agents)]
            .filter(Boolean)
            .join(" · ");
          return (
            <View key={account.key} style={styles.account}>
              <View style={styles.accountHead}>
                <View style={styles.face}>
                  <ProviderLogo id={account.provider ?? account.kind} size="xs" off={account.signedOut} />
                </View>
                <View style={styles.grow}>
                  <Text variant="subhead" tone="ink" style={styles.bold}>
                    {accountName(t, account)}
                  </Text>
                  {sub ? (
                    <Text variant="footnote" tone="muted">
                      {sub}
                    </Text>
                  ) : null}
                </View>
              </View>
              {usage ? <PlanMeter compact usage={usage} /> : null}
            </View>
          );
        })}
        {api ? (
          <View style={styles.account}>
            <View style={styles.accountHead}>
              <View style={styles.face}>
                <LineIcon variant="subhead" name="key" size={16} color={c.muted} />
              </View>
              <View style={styles.grow}>
                <Text variant="subhead" tone="ink" style={styles.bold}>
                  {t("usageOverview.api")}
                </Text>
                {apiLine ? (
                  <Text variant="footnote" tone="muted">
                    {apiLine}
                  </Text>
                ) : null}
              </View>
            </View>
            <View style={styles.apiMeter}>
              <Text variant="caption" tone="muted" style={styles.tabular}>
                {api.spentUsd !== undefined && api.budgetUsd !== undefined
                  ? t("usageOverview.apiSpent", {
                      spent: usdText(locale, api.spentUsd),
                      budget: usdText(locale, api.budgetUsd),
                    })
                  : t("usageOverview.apiShare", { percent: formatPercent(locale, api.percent) })}
              </Text>
              <Meter value={Math.min(100, api.percent)} label={t("usageOverview.api")} />
            </View>
          </View>
        ) : null}
      </View>
    </UsageCard>
  );
}

/**
 * A model's or an agent's row in Uso's lists, as the web draws it (ADR 0296): the lead, the name and the tokens on one
 * line, then its share's bar in its colour and the share in words; rows apart by space.
 */
function PartRow({
  lead,
  name,
  tokens,
  share,
  line,
  color,
}: {
  lead: ReactNode;
  name: string;
  tokens: string;
  share: number;
  line: string;
  color: string;
}) {
  return (
    <View style={styles.part}>
      <View style={styles.partHead}>
        {lead}
        <Text variant="subhead" tone="ink" style={styles.grow}>
          {name}
        </Text>
        <Text variant="subhead" tone="ink" style={[styles.bold, styles.tabular]}>
          {tokens}
        </Text>
      </View>
      <View style={styles.partFoot}>
        <View style={styles.grow}>
          <Meter value={share} label={`${name}: ${line}`} color={color} />
        </View>
        <Text variant="footnote" tone="muted" style={styles.tabular}>
          {line}
        </Text>
      </View>
    </View>
  );
}

/** The full list lives only while its sheet is on screen, including while it slides away. */
function Breakdown({ list, view, tones }: { list: OverviewList; view: UsageOverview; tones?: Map<string, string> }) {
  const { t, i18n } = useTranslation();
  const { scheme, colors } = useTheme();
  const dir = useDirectory();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  const more = list.all.length > list.rows.length;
  const { searchable, rows } = overviewMatches(list, query ?? "");
  const tokens = (n: number) => formatTokensShort(t, i18n.language, n);
  const close = () => setOpen(false);
  const row = (part: OverviewPart) => {
    const model = "key" in part;
    const key = model ? part.key : part.agentId;
    const tone = tones?.get(key) ?? tones?.get(OTHER_MODELS) ?? colors.ink;
    const [light, deep] = model ? [tone, tone] : gradientOf(agentLook(dir.agentById.get(key)).color);
    return (
      <PartRow
        key={key}
        lead={
          model ? (
            <View style={styles.lead}>
              <Swatch color={tone} />
              {part.provider ? <ProviderLogo id={part.provider} size="xs" /> : null}
            </View>
          ) : (
            <AgentFace agentId={key} size={24} live={false} />
          )
        }
        name={part.name}
        tokens={tokens(part.tokens)}
        share={(part.tokens / view.tokens) * 100}
        line={partLine(i18n.language, part, view.tokens)}
        color={scheme === "dark" ? light : deep}
      />
    );
  };
  return (
    <View style={styles.list}>
      <View style={styles.partHead}>
        <Text variant="footnote" tone="muted" style={[styles.bold, styles.grow]} accessibilityRole="header">
          {list.title}
        </Text>
        {more ? (
          <Button
            variant="text"
            size="sm"
            label={t("channel.long.more")}
            hint={list.title}
            onPress={() => {
              setQuery("");
              setOpen(true);
            }}
          />
        ) : null}
      </View>
      {list.rows.map(row)}
      {query !== null ? (
        <Sheet
          open={open}
          onClose={close}
          onGone={() => setQuery(null)}
          {...(searchable ? { detents: [0.8, 1] } : {})}
          header={
            <View>
              <SheetBar title={list.title} onClose={close} />
              <View style={styles.sheetIntro}>
                <Text variant="footnote" tone="muted">
                  {`${tokens(view.tokens)} ${totalUnit(t, i18n.language, view)}`}
                </Text>
                {searchable ? (
                  <SearchField
                    value={query}
                    onChangeText={setQuery}
                    placeholder={list.search}
                    accessibilityLabel={list.search}
                    returnKeyType="search"
                  />
                ) : null}
              </View>
            </View>
          }
        >
          {rows.length ? (
            <View style={styles.list}>{rows.map(row)}</View>
          ) : searchable && query.trim() ? (
            <NoResults title={t("filters.noResults")} label={t("filters.clearSearch")} onPress={() => setQuery("")} />
          ) : (
            <EmptyState size="inline" title={t("filters.noResults")} />
          )}
        </Sheet>
      ) : null}
    </View>
  );
}

function UsedCard({
  view,
  period,
  onPeriod,
}: {
  view: UsageOverview;
  period: UsageOverviewPeriod;
  onPeriod: (p: UsageOverviewPeriod) => void;
}) {
  const { t, i18n } = useTranslation();
  const { scheme } = useTheme();
  const c = useColors();
  const locale = i18n.language;
  const tokens = (n: number) => formatTokensShort(t, locale, n);
  const { models, agents } = useMemo(() => overviewLists(t, view), [t, view]);
  const tones = useMemo(() => {
    const slices = chartSlices("sky", scheme === "dark");
    return new Map(models.rows.map((m, i) => [m.key, slices[i % slices.length] ?? c.ink]));
  }, [models, scheme, c.ink]);
  const { days, average } = useMemo(
    () =>
      overviewDays(
        view,
        models.rows.map((m) => m.key).filter((k) => k !== OTHER_MODELS),
      ),
    [view, models],
  );
  const max = Math.max(1, ...days.map((d) => d.total));
  const top = Math.ceil((max * 1.06) / niceStep(max, 3)) * niceStep(max, 3);
  const columns = days.map((d) => ({
    key: d.date,
    ahead: d.ahead,
    value: (d.total / top) * 100,
    parts: models.rows.map((m) => ({
      key: m.key,
      value: ((d.parts[m.key] ?? 0) / top) * 100,
      color: tones.get(m.key) ?? c.ink,
    })),
  }));
  const cost = costLine(t, locale, view);
  const cache = cacheShare(view.kinds);
  const pick = () =>
    void pickOne({
      title: t("peopleUsage.periodLabel"),
      value: period,
      options: USAGE_PERIODS.map((p) => ({ key: p, label: t(`peopleUsage.period.${p}`) })),
    }).then((key) => {
      if (key) onPeriod(key as UsageOverviewPeriod);
    });
  const aside = (
    <Pressable
      onPress={pick}
      accessibilityRole="button"
      accessibilityLabel={`${t("peopleUsage.periodLabel")}: ${t(`peopleUsage.period.${period}`)}`}
      hitSlop={12}
      style={({ pressed }) => [styles.period, pressed && styles.pressed]}
    >
      <Text variant="footnote" tone="ink2">
        {t(`peopleUsage.period.${period}`)}
      </Text>
      <LineIcon variant="footnote" name="updown" size={14} color={c.muted} />
    </Pressable>
  );
  const kinds = [
    { key: "input", value: view.kinds.input, hint: t("usageOverview.kinds.inputHint") },
    {
      key: "cacheRead",
      value: view.kinds.cacheRead,
      hint: cache === null ? null : t("usageOverview.kinds.cacheReadHint", { percent: formatPercent(locale, cache) }),
    },
    { key: "cacheWrite", value: view.kinds.cacheWrite, hint: t("usageOverview.kinds.cacheWriteHint") },
    { key: "output", value: view.kinds.output, hint: t("usageOverview.kinds.outputHint") },
  ] as const;
  return (
    <UsageCard icon="chart" title={t("usageOverview.title")} aside={aside}>
      {view.tokens === 0 ? (
        <Text variant="small" tone="muted">
          {t("usageOverview.empty")}
        </Text>
      ) : (
        <>
          <View>
            <View style={styles.total}>
              <Text variant="display2" tone="ink" style={styles.tabular}>
                {tokens(view.tokens)}
              </Text>
              <Text variant="small" tone="muted">
                {totalUnit(t, locale, view)}
              </Text>
            </View>
            <Text variant="small" tone="ink2">
              {totalLine(t, locale, view)}
            </Text>
            {cost ? (
              <Text variant="small" tone="ink2">
                {cost}
              </Text>
            ) : null}
          </View>
          <View style={styles.chart}>
            <UsageDays
              days={columns}
              label={t("usageOverview.days.label")}
              labels={dayAxis(t, locale, days)}
              {...(average !== null && average > 0
                ? {
                    line: {
                      value: (average / top) * 100,
                      label: t("usageOverview.days.average", { value: tokens(average) }),
                    },
                  }
                : {})}
            />
            {days.some((d) => d.ahead) ? (
              <Text variant="caption" tone="faint" style={styles.note}>
                {t("usageOverview.days.ahead")}
              </Text>
            ) : null}
          </View>
          <Breakdown list={models} view={view} tones={tones} />
          {agents.rows.length > 0 ? <Breakdown list={agents} view={view} /> : null}
          <View style={styles.kinds} accessibilityLabel={t("usageOverview.kinds.label")}>
            {kinds.map((k) => (
              <View key={k.key} style={styles.kind}>
                <Text variant="footnote" tone="muted">
                  {t(`usageOverview.kinds.${k.key}`)}
                </Text>
                <Text variant="title3" tone="ink" style={styles.tabular}>
                  {tokens(k.value)}
                </Text>
                {k.hint ? (
                  <Text variant="caption" tone="faint">
                    {k.hint}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
        </>
      )}
    </UsageCard>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  tabular: { fontVariant: ["tabular-nums"] },
  pressed: { opacity: 0.6 },
  answer: { gap: 4 },
  start: { alignSelf: "flex-start", marginTop: 8 },
  tag: { position: "absolute", left: 4 },
  mark: { position: "absolute" },
  axis: { height: AXIS_CAPTION_HEIGHT, marginTop: 4 },
  axisLabel: { position: "absolute", width: 48, textAlign: "center" },
  rows: { gap: 16 },
  account: { gap: 8 },
  accountHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  // An account's bare mark or the key, in one column: no tile, as the lists' marks below.
  face: { width: 20, alignItems: "center" },
  apiMeter: { gap: 4 },
  period: { flexDirection: "row", alignItems: "center", gap: 4 },
  total: { flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 8 },
  chart: { gap: 8 },
  note: { alignSelf: "flex-end" },
  list: { gap: 16 },
  sheetIntro: { paddingHorizontal: SHEET_X, gap: 12, paddingBottom: 8 },
  part: { gap: 4 },
  partHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  partFoot: { flexDirection: "row", alignItems: "center", gap: 12 },
  lead: { flexDirection: "row", alignItems: "center", gap: 8 },
  kinds: { flexDirection: "row", flexWrap: "wrap", rowGap: 16 },
  kind: { width: "50%", gap: 0 },
});
