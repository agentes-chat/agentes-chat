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
  OTHER_MODELS,
  outlookWords,
  overviewDays,
  overviewModels,
  partLine,
  totalLine,
  totalUnit,
  usdText,
} from "@agenteschat/client/lib/usage-overview";
import {
  areaCells,
  areaClip,
  chartAreaTones,
  chartInk,
  chartSlices,
  lineTops,
  nearestPoint,
  smoothPath,
} from "@agenteschat/ui/sky/chart";
import { Canvas, DashPathEffect, Group, Path, Rect, Skia } from "@shopify/react-native-skia";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import { useOrg } from "@/providers/org";
import {
  Button,
  Disclosure,
  EmptyState,
  LineIcon,
  PressScale,
  ProviderLogo,
  Refreshing,
  RowPressable,
  Text,
  TOUCH,
  useFontScale,
  useTheme,
} from "@/ui";
import { useContentWidth } from "@/ui/pane";
import { openConnectAi } from "../ai/NoAiCard";
import { CellImage } from "../dashboards/cell-image";
import { AgentFace } from "../shared/Face";
import { useColors, useDirectory } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { pickOne } from "../shared/PickerSheet";
import { ChartAxis, useChartCursor } from "./charts";
import { agentTones, outlookReading } from "./logic";
import { Meter, openAgentUsage, PlanMeter, Swatch, UsageCard } from "./parts";
import { UsageDays } from "./UsageDays";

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
const burnY = (p: number) => PAD_TOP + (1 - Math.min(p, CEIL) / CEIL) * (BURN_H - PAD_TOP - 4);
const LIMIT_Y = burnY(100);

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
  const { t } = useTranslation();
  return (
    <>
      {view.outlook ? <OutlookCard view={view} outlook={view.outlook} /> : null}
      {view.accounts.length > 0 || view.api ? <OtherAccounts view={view} /> : null}
      <Refreshing busy={period !== view.period} label={t("common.loading")}>
        <UsedCard key={`${view.period}:${view.from}`} view={view} period={period} onPeriod={onPeriod} />
      </Refreshing>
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
      <BurnChart key={outlook.start} outlook={outlook} />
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
  // Keep the endpoint squares whole at either end of the time axis.
  const x = (at: number) => 4 + ((at - start) / span) * (width - 8);
  const points = useMemo(
    () =>
      width > 10
        ? outlook.points.map((p): [number, number] => [
            4 + ((Date.parse(p.at) - start) / span) * (width - 8),
            burnY(p.percent),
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
  const ahead: [number, number] = full !== null ? [x(full), LIMIT_Y] : [x(end), burnY(outlook.ends)];
  const short = full !== null;
  const [aheadX, aheadY] = ahead;
  // Straight lines as SVG path text: Skia parses them, nothing to build.
  const dashed = now ? `M${now[0]},${now[1]} L${aheadX},${aheadY}` : null;
  const limit = `M0,${LIMIT_Y} L${width},${LIMIT_Y}`;
  const ticks = burnTicks(i18n.language, outlook);
  const labels = burnLabels(t, i18n.language, outlook);
  const name = outlook.account ? accountName(t, outlook.account) : null;
  const cursor = useChartCursor(points.length, (px) => (points.length ? nearestPoint(points, px) : null));
  const on = cursor.index !== null ? points[cursor.index] : undefined;
  const sample = cursor.index !== null ? outlook.points[cursor.index] : undefined;
  const reading = sample ? outlookReading(i18n.language, outlook, sample) : null;
  const forecast = short ? c.danger : c.ink2;
  const axis = ticks.map((tick, i) => {
    const next = ticks[i + 1]?.at ?? end;
    return { label: tick.label, x: x(tick.center ? (tick.at + next) / 2 : tick.at) };
  });
  return (
    <View>
      {/* The two labels can coincide on the plot, especially just before a renewal. Let them wrap in a key. */}
      <View style={styles.key} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <View style={styles.keyItem}>
          <Swatch color={ink} />
          <Text variant="caption" tone="ink" style={[styles.bold, styles.tabular, styles.shrink]}>
            {reading ?? labels.now}
          </Text>
        </View>
        {!reading ? (
          <View style={styles.keyItem}>
            <Swatch color={forecast} />
            <Text variant="caption" style={[styles.bold, styles.tabular, styles.shrink, { color: forecast }]}>
              {labels.end}
            </Text>
          </View>
        ) : null}
      </View>
      <GestureDetector gesture={cursor.gesture}>
        <View
          {...cursor.controls}
          accessibilityLabel={name ? t("usageOverview.chart.label", { name }) : t("usageOverview.chart.apiLabel")}
          accessibilityValue={{ text: reading ?? `${labels.now}, ${labels.limit}, ${labels.end}` }}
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
              <Rect x={ahead[0] - 4} y={ahead[1] - 4} width={8} height={8} color={forecast} />
              {on ? (
                <>
                  <Rect x={on[0]} y={0} width={1} height={BURN_H} color={c.muted} />
                  <Rect x={on[0] - 6} y={on[1] - 6} width={12} height={12} color={c.raised} />
                  <Rect x={on[0] - 4} y={on[1] - 4} width={8} height={8} color={ink} />
                </>
              ) : null}
            </Canvas>
          ) : null}
          <Text
            variant="caption"
            style={[
              styles.tag,
              { bottom: BURN_H - LIMIT_Y + 4, color: short ? c.danger : c.muted, backgroundColor: c.raised },
            ]}
            importantForAccessibility="no"
          >
            {labels.limit}
          </Text>
        </View>
      </GestureDetector>
      <ChartAxis width={width} ticks={width > 10 ? axis : []} />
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
  onPress,
  selected,
}: {
  lead: ReactNode;
  name: string;
  tokens: string;
  share: number;
  line: string;
  color: string;
  onPress: () => void;
  selected?: boolean;
}) {
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`${name}: ${tokens}, ${line}`}
      hold={selected === undefined}
      onPress={onPress}
      style={styles.part}
    >
      <View style={styles.partHead}>
        {lead}
        <Text variant="subhead" tone="ink" style={styles.grow}>
          {name}
        </Text>
        <Text variant="subhead" tone="ink" style={[styles.bold, styles.tabular]}>
          {tokens}
        </Text>
        {selected === undefined ? <Disclosure /> : null}
      </View>
      <View style={styles.partFoot}>
        <View style={styles.grow}>
          <Meter value={share} label={`${name}: ${line}`} color={color} />
        </View>
        <Text variant="footnote" tone="muted" style={styles.tabular}>
          {line}
        </Text>
      </View>
    </RowPressable>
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
  const dir = useDirectory();
  const compact = useContentWidth() < 360 * useFontScale();
  const locale = i18n.language;
  const tokens = (n: number) => formatTokensShort(t, locale, n);
  const share = (n: number) => (view.tokens > 0 ? (n / view.tokens) * 100 : 0);
  const models = useMemo(() => overviewModels(t, view.models), [t, view.models]);
  const [focus, setFocus] = useState<string | null>(null);
  const series = useMemo(() => {
    const slices = chartSlices("sky", scheme === "dark");
    return models.map((m, i) => ({ ...m, color: slices[i % slices.length] ?? c.ink }));
  }, [models, scheme, c.ink]);
  const { days, average } = useMemo(
    () =>
      overviewDays(
        view,
        models.map((m) => m.key).filter((k) => k !== OTHER_MODELS),
      ),
    [view, models],
  );
  const agentColors = agentTones(
    view.agents.map((a) => agentLook(dir.anyAgent(a.agentId)).color),
    scheme === "dark",
  );
  const active = models.some((m) => m.key === focus) ? focus : null;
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
  const picker = (
    <PressScale
      fill={false}
      onPress={pick}
      accessibilityRole="button"
      accessibilityLabel={`${t("peopleUsage.periodLabel")}: ${t(`peopleUsage.period.${period}`)}`}
      hitSlop={12}
      style={styles.picker}
      contentStyle={styles.period}
    >
      <Text variant="footnote" tone="ink2" style={styles.shrink}>
        {t(`peopleUsage.period.${period}`)}
      </Text>
      <LineIcon variant="footnote" name="updown" size={14} color={c.muted} />
    </PressScale>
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
    <UsageCard icon="chart" title={t("usageOverview.title")} aside={compact ? null : picker}>
      {compact ? picker : null}
      {view.tokens === 0 ? (
        <EmptyState size="inline" title={t("usageOverview.empty")} />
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
              days={days}
              series={series}
              label={t("usageOverview.days.label")}
              amount={tokens}
              average={average}
              focus={active}
            />
            {days.some((d) => d.ahead) ? (
              <Text variant="caption" tone="faint" style={styles.note}>
                {t("usageOverview.days.ahead")}
              </Text>
            ) : null}
          </View>
          <View style={styles.list}>
            <Text variant="footnote" tone="muted" style={styles.bold} accessibilityRole="header">
              {t("usageOverview.byModel")}
            </Text>
            {series.map((m) => (
              <PartRow
                key={m.key}
                selected={active === m.key}
                onPress={() => setFocus(active === m.key ? null : m.key)}
                lead={
                  <View style={styles.lead}>
                    <Swatch color={m.color} />
                    {m.provider ? <ProviderLogo id={m.provider} size="xs" /> : null}
                  </View>
                }
                name={m.name}
                tokens={tokens(m.tokens)}
                share={share(m.tokens)}
                line={partLine(locale, m, view.tokens)}
                color={active && active !== m.key ? c.lineStrong : m.color}
              />
            ))}
          </View>
          {view.agents.length > 0 ? (
            <View style={styles.list}>
              <Text variant="footnote" tone="muted" style={styles.bold} accessibilityRole="header">
                {t("usageOverview.byAgent")}
              </Text>
              {view.agents.map((a, i) => (
                <PartRow
                  key={a.agentId}
                  onPress={() => openAgentUsage(a.agentId)}
                  lead={<AgentFace agentId={a.agentId} size={24} live={false} />}
                  name={a.name || t("channel.unknownAgent")}
                  tokens={tokens(a.tokens)}
                  share={share(a.tokens)}
                  line={partLine(locale, a, view.tokens)}
                  color={agentColors[i] ?? c.ink}
                />
              ))}
            </View>
          ) : null}
          <View style={styles.kinds} accessibilityLabel={t("usageOverview.kinds.label")}>
            {kinds.map((k) => (
              <View key={k.key} style={[styles.kind, compact && styles.full]}>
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
  shrink: { flexShrink: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
  answer: { gap: 4 },
  start: { alignSelf: "flex-start", marginTop: 8 },
  tag: { position: "absolute", left: 4 },
  key: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    columnGap: 12,
    rowGap: 4,
  },
  keyItem: { flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "100%" },
  rows: { gap: 16 },
  account: { gap: 8 },
  accountHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  // An account's bare mark or the key, in one column: no tile, as the lists' marks below.
  face: { width: 20, alignItems: "center" },
  apiMeter: { gap: 4 },
  picker: { alignSelf: "flex-start", maxWidth: "100%" },
  period: { flexDirection: "row", alignItems: "center", gap: 4 },
  total: { flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 8 },
  chart: { gap: 8 },
  note: { alignSelf: "flex-end" },
  list: { gap: 16 },
  part: { gap: 4, minHeight: TOUCH, justifyContent: "center" },
  partHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  partFoot: { flexDirection: "row", alignItems: "center", gap: 12 },
  lead: { flexDirection: "row", alignItems: "center", gap: 8 },
  kinds: { flexDirection: "row", flexWrap: "wrap", rowGap: 16 },
  kind: { width: "50%", paddingRight: 8 },
  full: { width: "100%" },
});
