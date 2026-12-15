import { amountLabels, type Bar } from "./chart.ts";

// Vertical bars along a timeline (months), each with its exact amount above it. The SVG
// scales to the frame's width. In its own file, apart from the host connection, so a
// test can draw it (test/node/sales-chart-labels.test.ts).
export function Columns({ bars }: { bars: Bar[] }) {
  const width = 600;
  const labelSpace = 36;
  const slot = width / bars.length;
  const amounts = amountLabels(bars, slot);
  // Room above the tallest bar for its amount: one line of text, or its length if upright.
  const topSpace = amounts === "level" ? 16 : 8 + 7 * Math.max(...bars.map((bar) => bar.revenue.length));
  const height = 168 + labelSpace + topSpace;
  // Past about 50 months a slot is narrower than a line of text, so the text shrinks to it.
  const amountSize = Math.min(11, slot * 0.9);
  const barWidth = Math.max(4, slot * 0.7);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Revenue by month" className="svg">
      {bars.map((bar, i) => {
        const h = bar.share * (height - labelSpace - topSpace);
        const x = i * slot + (slot - barWidth) / 2;
        const middle = x + barWidth / 2;
        const top = height - labelSpace - h;
        return (
          <g key={bar.label}>
            <rect x={x} y={top} width={barWidth} height={h} className="bar" rx={2}>
              <title>{`${bar.label}: ${bar.revenue} (${bar.detail})`}</title>
            </rect>
            {amounts === "level" ? (
              <text x={middle} y={top - 4} textAnchor="middle" className="amount-label" fontSize={amountSize}>
                {bar.revenue}
              </text>
            ) : (
              // Turned a quarter left around its own start, so it reads upwards from the bar.
              <text
                x={middle}
                y={top - 4}
                transform={`rotate(-90 ${middle} ${top - 4})`}
                dominantBaseline="central"
                className="amount-label"
                fontSize={amountSize}
              >
                {bar.revenue}
              </text>
            )}
            {/* Every month's label when they fit, otherwise every other one. */}
            {(bars.length <= 12 || i % 2 === 0) && (
              <text x={middle} y={height - labelSpace + 16} textAnchor="middle" className="axis">
                {bar.label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
