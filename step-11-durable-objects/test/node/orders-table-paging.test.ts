import { describe, expect, it } from "vitest";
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
} from "../../widgets/orders-table/paging.ts";

// The orders table's paging (widgets/orders-table/paging.ts): plain functions, so they
// run here in Node with no browser and no chat client.

function page(orderNos: string[], nextCursor: string | null): OrdersPage {
  return {
    orders: orderNos.map((order_no) => ({
      order_no,
      order_date: "2026-01-02",
      customer: "Bluebell",
      city: "Lahore",
      items: 1,
      units: 1,
      total: "10.00",
    })),
    page: { orders: orderNos.length, revenue: (orderNos.length * 10).toFixed(2) },
    nextCursor,
  };
}

describe("orders table paging", () => {
  it("starts on the model's page, keeps its filters and drops its cursor", () => {
    const paging = startPaging({ customer: "blue", limit: 2, cursor: "from-the-model" }, page(["SO-3", "SO-2"], "c1"));
    expect(paging.filters).toEqual({ customer: "blue", limit: 2 });
    expect(currentPage(paging).orders.map((o) => o.order_no)).toEqual(["SO-3", "SO-2"]);
    expect(canGoBack(paging)).toBe(false);
    expect(canGoNext(paging)).toBe(true);
  });

  it("asks for the next page with the same filters and the page's own cursor", () => {
    const paging = startPaging({ customer: "blue", limit: 2 }, page(["SO-3", "SO-2"], "c1"));
    expect(nextPageArguments(paging)).toEqual({ customer: "blue", limit: 2, cursor: "c1" });
  });

  it("works when the model passed no arguments at all", () => {
    const paging = startPaging(undefined, page(["SO-3"], "c1"));
    expect(nextPageArguments(paging)).toEqual({ cursor: "c1" });
  });

  it("goes back without a server call, and forward again from what it already has", () => {
    let paging = startPaging({}, page(["SO-3", "SO-2"], "c1"));
    paging = addNextPage(paging, page(["SO-1"], null));
    expect(paging.current).toBe(1);
    expect(canGoNext(paging)).toBe(false); // the last page: nextCursor is null

    paging = showPrevious(paging);
    expect(currentPage(paging).orders[0]!.order_no).toBe("SO-3");
    expect(hasCachedNext(paging)).toBe(true); // page 2 is remembered, no fetch needed

    paging = showNext(paging);
    expect(currentPage(paging).orders[0]!.order_no).toBe("SO-1");
  });

  it("refuses to build arguments past the last page", () => {
    const paging = startPaging({}, page(["SO-1"], null));
    expect(canGoNext(paging)).toBe(false);
    expect(() => nextPageArguments(paging)).toThrow(/last page/);
  });

  it("never goes back past the first page", () => {
    const paging = startPaging({}, page(["SO-1"], null));
    expect(showPrevious(paging)).toBe(paging);
  });

  it("never carries a company: the filters are only what the model passed", () => {
    const paging = startPaging({ from: "2026-01-01" }, page(["SO-1"], "c1"));
    expect(Object.keys(nextPageArguments(paging)).sort()).toEqual(["cursor", "from"]);
  });
});
