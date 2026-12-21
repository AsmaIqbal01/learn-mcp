import { useStockroomApp } from "../shared/useStockroomApp.ts";
import { layoutFor, titleFor, toBars, type Bar, type SalesSummary } from "./chart.ts";
import { Columns } from "./Columns.tsx";
import "./sales-chart.css";

// The sales chart for get_sales_summary: plain SVG bars, no chart library, so the widget
// stays small and every line here can be read. Every bar shows its exact amount as text.
export function SalesChart() {
  const { result, error } = useStockroomApp<SalesSummary>("Stockroom sales chart");

  if (error) return <p className="error">{error}</p>;
  if (!result) return <p className="muted">Loading sales…</p>;

  const bars = toBars(result);
  return (
    <figure className="chart">
      <figcaption>
        <strong>{titleFor(result)}</strong>
        <span className="muted">
          {" "}
          · {result.totals.orders} orders, {result.totals.revenue} in total
        </span>
      </figcaption>
      {bars.length === 0 ? (
        <p className="muted">No sales in this period.</p>
      ) : layoutFor(result.groupBy) === "columns" ? (
        <Columns bars={bars} />
      ) : (
        <Rows bars={bars} />
      )}
      {result.truncated && <p className="muted">Showing the top {bars.length}. Ask for more to see the rest.</p>}
    </figure>
  );
}

// Horizontal bars for a ranking (products, customers), with the name and amount beside
// each bar. Plain HTML rows, so long names wrap instead of being cut off.
function Rows({ bars }: { bars: Bar[] }) {
  return (
    <ol className="rows">
      {bars.map((bar) => (
        <li key={bar.label} title={bar.detail}>
          <span className="name">{bar.label}</span>
          <span className="track">
            <span className="fill" style={{ width: `${Math.max(bar.share * 100, 0.5)}%` }} />
          </span>
          <span className="amount">{bar.revenue}</span>
        </li>
      ))}
    </ol>
  );
}
