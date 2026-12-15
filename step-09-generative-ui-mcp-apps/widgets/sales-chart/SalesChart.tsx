import { useStockroomApp } from "../shared/useStockroomApp.ts";
import { layoutFor, titleFor, toBars, type Bar, type SalesSummary } from "./chart.ts";
import "./sales-chart.css";

// The sales chart for get_sales_summary: plain SVG bars, no chart library, so the widget
// stays small and every line here can be read. A table under the chart gives the exact
// numbers, for screen readers and for anyone who wants them.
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

// Vertical bars along a timeline (months). The SVG scales to the frame's width.
function Columns({ bars }: { bars: Bar[] }) {
  const width = 600;
  const height = 220;
  const labelSpace = 36;
  const slot = width / bars.length;
  const barWidth = Math.max(4, slot * 0.7);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Revenue by month" className="svg">
      {bars.map((bar, i) => {
        const h = bar.share * (height - labelSpace - 16);
        const x = i * slot + (slot - barWidth) / 2;
        return (
          <g key={bar.label}>
            <rect x={x} y={height - labelSpace - h} width={barWidth} height={h} className="bar" rx={2}>
              <title>{`${bar.label}: ${bar.revenue} (${bar.detail})`}</title>
            </rect>
            {/* Every month's label when they fit, otherwise every other one. */}
            {(bars.length <= 12 || i % 2 === 0) && (
              <text x={x + barWidth / 2} y={height - labelSpace + 16} textAnchor="middle" className="axis">
                {bar.label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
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
