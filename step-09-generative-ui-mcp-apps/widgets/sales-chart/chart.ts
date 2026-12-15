// Turns get_sales_summary's result into bars, kept apart from React so it can be tested on
// its own (test/node/sales-chart.test.ts).
//
// The tool's rows have different columns for each grouping (src/sales/questions.ts):
//   month:    month, orders, revenue
//   product:  product, category, units, revenue
//   customer: customer, city, orders, revenue
// so the chart picks the label and the extra detail by groupBy. Every bar is revenue.

export type GroupBy = "month" | "product" | "customer";
type Cell = string | number | null;

// get_sales_summary's structuredContent (src/tools/get-sales-summary.ts, outputSchema).
export interface SalesSummary {
  groupBy: GroupBy;
  period: { from: string | null; to: string | null };
  totals: { orders: number; revenue: string };
  groups: Record<string, Cell>[];
  truncated: boolean;
}

export interface Bar {
  label: string;
  // Revenue as the tool sent it ("845.20"), shown as is so no cent changes.
  revenue: string;
  // From 0 to 1: this bar's length as a share of the longest bar.
  share: number;
  // A second fact for the tooltip and the table, such as "12 orders" or "40 units".
  detail: string;
}

const LABEL: Record<GroupBy, string> = { month: "month", product: "product", customer: "customer" };

function detailOf(groupBy: GroupBy, row: Record<string, Cell>): string {
  if (groupBy === "product") return `${row.units ?? 0} units${row.category ? `, ${row.category}` : ""}`;
  return `${row.orders ?? 0} orders${groupBy === "customer" && row.city ? `, ${row.city}` : ""}`;
}

export function toBars(summary: SalesSummary): Bar[] {
  const rows = summary.groups.map((row) => ({
    label: String(row[LABEL[summary.groupBy]] ?? "(none)"),
    revenue: String(row.revenue ?? "0.00"),
    value: Number(row.revenue ?? 0),
    detail: detailOf(summary.groupBy, row),
  }));
  // Revenue can't be negative, but a refund-only group could be 0: no bar, still a row.
  const max = Math.max(0, ...rows.map((row) => row.value));
  return rows.map(({ value, ...bar }) => ({ ...bar, share: max > 0 ? value / max : 0 }));
}

// Months run along the bottom, oldest first, as a timeline; products and customers are a
// ranking, best first, easier to read as horizontal bars with room for long names.
export function layoutFor(groupBy: GroupBy): "columns" | "rows" {
  return groupBy === "month" ? "columns" : "rows";
}

// How the amounts above the month bars are drawn. "level" reads normally, but needs a slot
// as wide as the amount; with many months or large amounts they would run into each other,
// so they turn "upright" (along the bar) instead. Never dropped or rounded. The slot width
// is in the SVG's own units, where a character of the 11px label is at most 7 wide.
export function amountLabels(bars: Bar[], slot: number): "level" | "upright" {
  const longest = Math.max(0, ...bars.map((bar) => bar.revenue.length));
  return longest * 7 <= slot ? "level" : "upright";
}

export function titleFor(summary: SalesSummary): string {
  const by = { month: "Revenue by month", product: "Revenue by product", customer: "Revenue by customer" }[summary.groupBy];
  const { from, to } = summary.period;
  if (!from && !to) return by;
  return `${by}, ${from ?? "start"} to ${to ?? "latest"}`;
}
