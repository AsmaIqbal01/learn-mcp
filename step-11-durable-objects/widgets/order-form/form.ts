// The order form's rules, kept apart from React so they can be tested on their own
// (test/node/order-form.test.ts). They mirror create_order's own checks
// (src/tools/create-order.ts), so the user sees a problem before pressing Create order.
// The server still checks everything again: these only save a wasted round trip.

// start_order's structuredContent (src/tools/start-order.ts, outputSchema).
export interface OrderOptions {
  customers: { name: string; email: string; city: string }[];
  products: { name: string; list_price: string }[];
  truncated: { customers: boolean; products: boolean };
  draft: { customerEmail: string | null; customerName: string | null; items: { product: string; quantity: number }[] };
}

// One line of the form. Quantity is kept as typed, so a half-typed number isn't lost.
export interface Line {
  product: string;
  quantity: string;
}

export interface FormValues {
  customerEmail: string;
  // The name the user gave that fits no single customer. Shown as a hint, never sent.
  unmatchedName?: string | null;
  // YYYY-MM-DD, or empty for today.
  orderDate: string;
  lines: Line[];
}

// create_order's arguments (its inputSchema), built only from what the user entered.
export interface CreateOrderArguments {
  customerEmail: string;
  orderDate?: string;
  items: { product: string; quantity: number }[];
}

export function initialValues(options: OrderOptions): FormValues {
  const lines = options.draft.items.map((item) => ({ product: item.product, quantity: String(item.quantity) }));
  return {
    customerEmail: options.draft.customerEmail ?? "",
    unmatchedName: options.draft.customerName,
    orderDate: "",
    lines: lines.length > 0 ? lines : [{ product: "", quantity: "1" }],
  };
}

// The line under the customer's email: who the email belongs to, so a wrong pick is easy to
// see, or, while it is empty, the name the server couldn't match to exactly one customer.
export function customerHint(values: FormValues, options: OrderOptions): string | null {
  const email = values.customerEmail.trim().toLowerCase();
  if (!email) {
    const name = values.unmatchedName;
    return name ? `"${name}" doesn't match exactly one customer. Choose a customer.` : null;
  }
  const customer = options.customers.find((c) => c.email.toLowerCase() === email);
  return customer ? `${customer.name}, ${customer.city}` : null;
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

// Every problem with the form, in words for the user; an empty list means it can be sent.
export function problems(values: FormValues, today: string): string[] {
  const found: string[] = [];
  const email = values.customerEmail.trim();
  if (!email) found.push("Choose a customer.");
  else if (!EMAIL.test(email)) found.push("The customer's email doesn't look right.");

  if (values.orderDate && !DAY.test(values.orderDate)) found.push("Give the date as YYYY-MM-DD, or leave it empty for today.");
  else if (values.orderDate > today) found.push(`The order date can't be after today (${today}).`);

  const filled = values.lines.filter((line) => line.product.trim() !== "");
  if (filled.length === 0) found.push("Add at least one product.");
  if (filled.length > 50) found.push("An order can have at most 50 products.");
  const names = filled.map((line) => line.product.trim().toLowerCase());
  if (new Set(names).size !== names.length) found.push("Each product may appear only once: add the quantities together.");
  for (const line of filled) {
    const quantity = Number(line.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10_000) {
      found.push(`Quantity for ${line.product.trim()} must be a whole number from 1 to 10000.`);
    }
  }
  return found;
}

export function toArguments(values: FormValues): CreateOrderArguments {
  return {
    customerEmail: values.customerEmail.trim().toLowerCase(),
    ...(values.orderDate ? { orderDate: values.orderDate } : {}),
    items: values.lines
      .filter((line) => line.product.trim() !== "")
      .map((line) => ({ product: line.product.trim(), quantity: Number(line.quantity) })),
  };
}

// The total at today's catalog prices, in cents so no cent is lost, or null while a
// product isn't in the list (typed by hand). create_order sets the real prices.
export function estimatedTotal(values: FormValues, options: OrderOptions): string | null {
  const prices = new Map(options.products.map((p) => [p.name.toLowerCase(), Math.round(Number(p.list_price) * 100)]));
  let cents = 0;
  for (const line of values.lines) {
    if (line.product.trim() === "") continue;
    const price = prices.get(line.product.trim().toLowerCase());
    const quantity = Number(line.quantity);
    if (price === undefined || !Number.isInteger(quantity)) return null;
    cents += price * quantity;
  }
  return (cents / 100).toFixed(2);
}
