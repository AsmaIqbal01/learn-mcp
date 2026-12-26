import { WIDGET_HTML } from "./html.generated.js";

// Every widget the server offers, one entry per folder in widgets/. The HTML comes from
// npm run build:widgets; if a widget here has no built file, the typecheck fails.
//
// A widget's HTML is the same for every company and holds no data: the data reaches it
// only as the result of a tool call, made with the caller's own token. So serving the
// HTML can't leak one company's data to another.
export interface Widget {
  // The ui:// address a tool points at with _meta.ui.resourceUri.
  uri: string;
  // Shown in resource lists.
  name: string;
  description: string;
  html: string;
}

export const WIDGETS = {
  ordersTable: {
    uri: "ui://stockroom/orders-table.html",
    name: "Orders table",
    description: "A table of the company's orders, newest first, with Back and Next page buttons. Opened by list_orders.",
    html: WIDGET_HTML["orders-table"],
  },
  salesChart: {
    uri: "ui://stockroom/sales-chart.html",
    name: "Sales chart",
    description:
      "A bar chart of the company's revenue: by month as a trend, or by product or customer as a ranking, with the " +
      "exact amounts beside the bars. Opened by get_sales_summary.",
    html: WIDGET_HTML["sales-chart"],
  },
  orderForm: {
    uri: "ui://stockroom/order-form.html",
    name: "Order form",
    description:
      "A form where the user picks a customer and products, sees the estimated total and presses Create order, which " +
      "saves the order. Opened by start_order.",
    html: WIDGET_HTML["order-form"],
  },
} as const satisfies Record<string, Widget>;
