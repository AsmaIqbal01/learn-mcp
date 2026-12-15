import { describe, expect, it } from "vitest";
import { layoutFor, titleFor, toBars, type SalesSummary } from "../../widgets/sales-chart/chart.ts";

// The sales chart's logic (widgets/sales-chart/chart.ts), with rows shaped exactly as
// get_sales_summary returns them for each grouping (src/sales/questions.ts).

function summary(groupBy: SalesSummary["groupBy"], groups: SalesSummary["groups"], period = { from: null, to: null }): SalesSummary {
  return { groupBy, period, totals: { orders: 10, revenue: "300.00" }, groups, truncated: false };
}

describe("sales chart", () => {
  it("draws months as columns, oldest first, scaled to the best month", () => {
    const bars = toBars(
      summary("month", [
        { month: "2026-01", orders: 4, revenue: "100.00" },
        { month: "2026-02", orders: 6, revenue: "200.00" },
      ]),
    );
    expect(bars.map((b) => b.label)).toEqual(["2026-01", "2026-02"]);
    expect(bars.map((b) => b.share)).toEqual([0.5, 1]);
    expect(bars[0]!.detail).toBe("4 orders");
    expect(layoutFor("month")).toBe("columns");
  });

  it("labels products by name, with units and category as the detail", () => {
    const [bar] = toBars(summary("product", [{ product: "Dish Soap 1L", category: "Cleaning", units: 40, revenue: "86.40" }]));
    expect(bar).toEqual({ label: "Dish Soap 1L", revenue: "86.40", share: 1, detail: "40 units, Cleaning" });
    expect(layoutFor("product")).toBe("rows");
  });

  it("labels customers by name, with orders and city as the detail", () => {
    const [bar] = toBars(summary("customer", [{ customer: "Bluebell", city: "Lahore", orders: 7, revenue: "12.00" }]));
    expect(bar!.label).toBe("Bluebell");
    expect(bar!.detail).toBe("7 orders, Lahore");
  });

  it("shows revenue exactly as the tool sent it, so no cent changes", () => {
    const [bar] = toBars(summary("month", [{ month: "2026-03", orders: 1, revenue: "7222.21" }]));
    expect(bar!.revenue).toBe("7222.21");
  });

  it("copes with no sales at all, and with a group of zero revenue", () => {
    expect(toBars(summary("month", []))).toEqual([]);
    const bars = toBars(summary("customer", [{ customer: "Nobody", city: null, orders: 0, revenue: "0.00" }]));
    expect(bars[0]!.share).toBe(0);
  });

  it("names the period in the title only when there is one", () => {
    expect(titleFor(summary("month", []))).toBe("Revenue by month");
    expect(titleFor(summary("product", [], { from: "2026-01-01", to: null } as never))).toBe(
      "Revenue by product, 2026-01-01 to latest",
    );
  });
});
