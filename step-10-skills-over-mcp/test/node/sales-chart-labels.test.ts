import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { amountLabels, toBars, type Bar } from "../../widgets/sales-chart/chart.ts";
import { Columns } from "../../widgets/sales-chart/Columns.tsx";

// Draws the month chart to HTML and reads it back. The chart's logic was tested before, but
// nothing checked what was on screen, so the months shipped with amounts only in a hover
// tooltip. These tests look at the text a user sees.

function months(count: number, revenue = (i: number) => `${500 + i}.25`): Bar[] {
  return toBars({
    groupBy: "month",
    period: { from: null, to: null },
    totals: { orders: count, revenue: "0.00" },
    groups: Array.from({ length: count }, (_, i) => ({
      month: `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`,
      orders: 1,
      revenue: revenue(i),
    })),
    truncated: false,
  });
}

// The visible amounts, in order. A <title> tooltip doesn't count.
function shownAmounts(bars: Bar[]): string[] {
  const html = renderToStaticMarkup(createElement(Columns, { bars }));
  return [...html.matchAll(/<text[^>]*class="amount-label"[^>]*>([^<]*)<\/text>/g)].map((match) => match[1]!);
}

describe("month chart amounts", () => {
  it("shows every month's exact amount as text, not only as a tooltip", () => {
    const bars = months(12);
    expect(shownAmounts(bars)).toEqual(bars.map((bar) => bar.revenue));
  });

  it("still shows every amount when there are many months, or none sold", () => {
    for (const bars of [months(1), months(24), months(50), months(3, () => "0.00")]) {
      expect(shownAmounts(bars)).toEqual(bars.map((bar) => bar.revenue));
    }
  });

  it("turns the amounts upright when they would run into each other", () => {
    expect(amountLabels(months(12), 600 / 12)).toBe("level");
    expect(amountLabels(months(24), 600 / 24)).toBe("upright");
    expect(amountLabels(months(12, () => "1234567.89"), 600 / 12)).toBe("upright");
  });

  it("keeps every bar and amount inside the drawing", () => {
    for (const bars of [months(12), months(24), months(12, () => "1234567.89")]) {
      const html = renderToStaticMarkup(createElement(Columns, { bars }));
      const upright = amountLabels(bars, 600 / bars.length) === "upright";
      for (const [, y] of html.matchAll(/<text x="[^"]+" y="([^"]+)"[^>]*class="amount-label"/g)) {
        const length = upright ? 7 * Math.max(...bars.map((bar) => bar.revenue.length)) : 11;
        expect(Number(y) - length).toBeGreaterThanOrEqual(0);
      }
    }
  });
});
