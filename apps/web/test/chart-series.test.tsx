import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { parseChart } from "@agenteschat/client/lib/chart";
import { cleanup, render as draw } from "@testing-library/react";
import type { ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { ChartView } from "@/components/ChartBlock";
import { createI18n } from "@/i18n";

afterEach(cleanup);

const i18n = createI18n("pt-BR");
const render = (ui: ReactNode) => draw(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);

const chart = (extra: Record<string, unknown>) => {
  const spec = parseChart(
    JSON.stringify({
      type: "bar",
      title: "Pagantes por dia",
      labels: ["25/11", "26/11", "27/11"],
      series: [
        { name: "Novos", values: [6, 3, 0] },
        { name: "Renovando", values: [2, 1, 4] },
      ],
      ...extra,
    }),
  );
  if (!spec) throw new Error("expected a chart");
  return spec;
};

const bars = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(".chart-col__bar")];

describe("bar charts of several series", () => {
  test("stacked columns: every series drawn, each part on the one under it, totals over each column", () => {
    const { container } = render(<ChartView spec={chart({ stacked: true, vertical: true })} />);
    expect(container.querySelector(".chart-series")?.getAttribute("data-vertical")).toBe("true");
    // Two series at three days: six parts, none dropped.
    expect(bars(container)).toHaveLength(6);
    const [newA, renewA] = bars(container);
    // The tallest stack (6 + 2) fills the column: "Renovando" starts where "Novos" ends.
    expect(newA?.style.bottom).toBe("0%");
    expect(renewA?.style.bottom).toBe("75%");
    expect([...container.querySelectorAll(".chart-col__total")].map((t) => t.textContent)).toEqual(["8", "4", "4"]);
    expect([...container.querySelectorAll(".chart-legend span")].map((s) => s.textContent)).toEqual([
      "Novos",
      "Renovando",
    ]);
  });

  test("side by side rows: each series in its own lane from zero, both values said", () => {
    const { container } = render(<ChartView spec={chart({})} />);
    expect(container.querySelector(".chart-series")?.getAttribute("data-vertical")).toBe("false");
    const [newA, renewA] = bars(container);
    expect(newA?.style.left).toBe("0%");
    expect(renewA?.style.left).toBe("0%");
    expect(renewA?.style.top).toBe("50%");
    expect(container.querySelector(".chart-bar__value")?.textContent).toBe("6 · 2");
  });

  test("one series going right keeps the dithered bars", () => {
    const one = parseChart(
      JSON.stringify({ type: "bar", title: "X", labels: ["a", "b"], series: [{ name: "X", values: [1, 2] }] }),
    );
    if (!one) throw new Error("expected a chart");
    const { container } = render(<ChartView spec={one} />);
    expect(container.querySelector(".chart-bars")).not.toBeNull();
    expect(container.querySelector(".chart-series")).toBeNull();
  });
});
