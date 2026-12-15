// The table's paging, kept apart from React so it can be tested on its own
// (test/node/orders-table-paging.test.ts).
//
// list_orders pages with a cursor: each result carries nextCursor, which goes back in
// unchanged with the same filters to get the next page. The table remembers the pages it
// has already shown, so Back needs no server call, and Next on a page it already has
// shows that page again instead of fetching it twice.

// list_orders' structuredContent (src/tools/list-orders.ts, outputSchema).
export interface Order {
  order_no: string;
  order_date: string;
  customer: string;
  city: string;
  items: number;
  units: number;
  total: string;
}
export interface OrdersPage {
  orders: Order[];
  page: { orders: number; revenue: string };
  nextCursor: string | null;
}

// The filters the model called list_orders with. The widget repeats them on every page;
// it never adds a company (no tool accepts one) and never changes the filters itself.
export type Filters = Record<string, unknown>;

export interface Paging {
  filters: Filters;
  // Pages shown so far, in order, and which one is on screen.
  pages: OrdersPage[];
  current: number;
}

// The first page, as the model's own call returned it. Its cursor is dropped from the
// filters: later pages use the cursor from the page before them.
export function startPaging(args: Filters | undefined, first: OrdersPage): Paging {
  const { cursor: _cursor, ...filters } = args ?? {};
  return { filters, pages: [first], current: 0 };
}

export function currentPage(paging: Paging): OrdersPage {
  return paging.pages[paging.current]!;
}

export function canGoBack(paging: Paging): boolean {
  return paging.current > 0;
}

export function canGoNext(paging: Paging): boolean {
  return paging.current < paging.pages.length - 1 || currentPage(paging).nextCursor !== null;
}

// True when Next can show a page it already has, with no call to the server.
export function hasCachedNext(paging: Paging): boolean {
  return paging.current < paging.pages.length - 1;
}

// The arguments for fetching the next page: the same filters, plus the cursor.
export function nextPageArguments(paging: Paging): Filters {
  const cursor = currentPage(paging).nextCursor;
  if (cursor === null) throw new Error("This is the last page.");
  return { ...paging.filters, cursor };
}

export function showNext(paging: Paging): Paging {
  return hasCachedNext(paging) ? { ...paging, current: paging.current + 1 } : paging;
}

export function addNextPage(paging: Paging, page: OrdersPage): Paging {
  return { ...paging, pages: [...paging.pages.slice(0, paging.current + 1), page], current: paging.current + 1 };
}

export function showPrevious(paging: Paging): Paging {
  return canGoBack(paging) ? { ...paging, current: paging.current - 1 } : paging;
}
