import { useEffect, useState } from "react";
import { errorText, useStockroomApp } from "../shared/useStockroomApp.ts";
import {
  addNextPage,
  canGoBack,
  canGoNext,
  currentPage,
  hasCachedNext,
  nextPageArguments,
  showNext,
  showPrevious,
  startPaging,
  type OrdersPage,
  type Paging,
} from "./paging.ts";
import "./orders-table.css";

// The orders table for list_orders. The model's call fills the first page; Next fetches
// the following page by calling list_orders again from inside the widget, through the
// host, with the user's own connection, so it sees only the user's company.
export function OrdersTable() {
  const { app, input, result, error } = useStockroomApp<OrdersPage>("Stockroom orders");
  const [paging, setPaging] = useState<Paging | null>(null);
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  // A new call from the model (new filters) starts the table again from its first page.
  useEffect(() => {
    if (result) {
      setPaging(startPaging(input, result));
      setPageError(null);
    }
  }, [result, input]);

  if (error) return <p className="error">{error}</p>;
  if (!paging) return <p className="muted">Loading orders…</p>;

  const page = currentPage(paging);

  async function next() {
    if (!paging) return;
    if (hasCachedNext(paging)) {
      setPaging(showNext(paging));
      return;
    }
    if (!app) return;
    setLoading(true);
    setPageError(null);
    try {
      const fetched = await app.callServerTool({ name: "list_orders", arguments: nextPageArguments(paging) });
      if (fetched.isError) {
        setPageError(errorText(fetched.content));
        return;
      }
      const nextPaging = addNextPage(paging, fetched.structuredContent as unknown as OrdersPage);
      setPaging(nextPaging);
      // Tell the model, without a chat message, which page the user is looking at, so a
      // follow-up such as "the second order here" refers to the right one.
      const shown = currentPage(nextPaging);
      await app.updateModelContext({
        content: [
          {
            type: "text",
            text:
              `The user paged the orders table to page ${nextPaging.current + 1}: ` +
              (shown.orders.map((order) => order.order_no).join(", ") || "no orders"),
          },
        ],
      });
    } catch {
      // A lost connection or a host that refuses the call, not a tool error.
      setPageError("Couldn't load the next page. Try again, or ask for the next page in the chat.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="orders">
      {page.orders.length === 0 ? (
        <p className="muted">No orders match these filters.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Date</th>
              <th scope="col">Customer</th>
              <th scope="col">City</th>
              <th scope="col" className="number">Items</th>
              <th scope="col" className="number">Units</th>
              <th scope="col" className="number">Total</th>
            </tr>
          </thead>
          <tbody>
            {page.orders.map((order) => (
              <tr key={order.order_no}>
                <td className="order-no">{order.order_no}</td>
                <td>{order.order_date}</td>
                <td>{order.customer}</td>
                <td>{order.city}</td>
                <td className="number">{order.items}</td>
                <td className="number">{order.units}</td>
                <td className="number">{order.total}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="footer">
        <span className="muted">
          Page {paging.current + 1}: {page.page.orders} order(s), {page.page.revenue} in total
        </span>
        <span className="buttons">
          <button type="button" onClick={() => setPaging(showPrevious(paging))} disabled={!canGoBack(paging) || loading}>
            Back
          </button>
          <button type="button" onClick={next} disabled={!canGoNext(paging) || loading}>
            {loading ? "Loading…" : "Next page"}
          </button>
        </span>
      </div>
      {pageError && <p className="error">{pageError}</p>}
    </div>
  );
}
