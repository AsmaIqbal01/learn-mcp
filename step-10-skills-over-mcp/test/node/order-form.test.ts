import { describe, expect, it } from "vitest";
import { customerHint, estimatedTotal, initialValues, problems, toArguments, type OrderOptions } from "../../widgets/order-form/form.ts";

// The order form's rules (widgets/order-form/form.ts). They mirror create_order's own
// checks, so the user sees a problem before pressing Create order; create_order still
// checks everything again on the server.

const TODAY = "2026-12-15";

const options: OrderOptions = {
  customers: [{ name: "Bluebell Pharmacy", email: "stock@bluebellpharmacy.example", city: "Lahore" }],
  products: [
    { name: "Dish Soap 1L", list_price: "2.16" },
    { name: "Green Tea 100g", list_price: "3.10" },
  ],
  truncated: { customers: false, products: false },
  draft: { customerEmail: null, customerName: null, items: [] },
};

const good = {
  customerEmail: "stock@bluebellpharmacy.example",
  orderDate: "",
  lines: [{ product: "Dish Soap 1L", quantity: "3" }],
};

describe("order form", () => {
  it("starts from the model's draft, or with one empty line", () => {
    expect(initialValues(options).lines).toEqual([{ product: "", quantity: "1" }]);
    const filled = initialValues({
      ...options,
      draft: { customerEmail: "stock@bluebellpharmacy.example", customerName: null, items: [{ product: "Green Tea 100g", quantity: 2 }] },
    });
    expect(filled.customerEmail).toBe("stock@bluebellpharmacy.example");
    expect(filled.lines).toEqual([{ product: "Green Tea 100g", quantity: "2" }]);
  });

  it("shows whose email is chosen, or the name that matched no single customer", () => {
    expect(customerHint(good, options)).toBe("Bluebell Pharmacy, Lahore");
    expect(customerHint({ ...good, customerEmail: "who@example.com" }, options)).toBeNull();
    expect(customerHint({ ...good, customerEmail: "" }, options)).toBeNull();
    // As the form opens with a name that fits several customers.
    const opened = initialValues({ ...options, draft: { ...options.draft, customerName: "Supplies" } });
    expect(customerHint(opened, options)).toBe('"Supplies" doesn\'t match exactly one customer. Choose a customer.');
    expect(customerHint({ ...opened, customerEmail: good.customerEmail }, options)).toBe("Bluebell Pharmacy, Lahore");
    // "Start another order" opens an empty form, which forgets the name.
    expect(customerHint(initialValues(options), options)).toBeNull();
    // The name is only a hint: it is never sent to create_order.
    expect(toArguments({ ...good, unmatchedName: "Supplies" })).not.toHaveProperty("unmatchedName");
  });

  it("accepts a complete order", () => {
    expect(problems(good, TODAY)).toEqual([]);
  });

  it("catches each mistake create_order would refuse, in plain words", () => {
    expect(problems({ ...good, customerEmail: "" }, TODAY)).toContain("Choose a customer.");
    expect(problems({ ...good, customerEmail: "not-an-email" }, TODAY)).toContain("The customer's email doesn't look right.");
    expect(problems({ ...good, orderDate: "2026-12-16" }, TODAY)[0]).toMatch(/can't be after today/);
    expect(problems({ ...good, lines: [{ product: "", quantity: "1" }] }, TODAY)).toContain("Add at least one product.");
    expect(problems({ ...good, lines: [{ product: "Dish Soap 1L", quantity: "0" }] }, TODAY)[0]).toMatch(/whole number from 1 to 10000/);
    expect(problems({ ...good, lines: [{ product: "Dish Soap 1L", quantity: "1.5" }] }, TODAY)[0]).toMatch(/whole number/);
    expect(
      problems({ ...good, lines: [{ product: "Dish Soap 1L", quantity: "1" }, { product: "dish soap 1l", quantity: "2" }] }, TODAY),
    ).toContain("Each product may appear only once: add the quantities together.");
  });

  it("sends only what the user entered: no company, no prices, no empty lines", () => {
    const args = toArguments({
      customerEmail: "  Stock@BluebellPharmacy.example ",
      orderDate: "",
      lines: [{ product: " Dish Soap 1L ", quantity: "3" }, { product: "", quantity: "1" }],
    });
    expect(args).toEqual({ customerEmail: "stock@bluebellpharmacy.example", items: [{ product: "Dish Soap 1L", quantity: 3 }] });
    expect(toArguments({ ...good, orderDate: "2026-12-01" }).orderDate).toBe("2026-12-01");
  });

  it("estimates the total in cents at catalog prices, or gives none for a typed-in product", () => {
    expect(
      estimatedTotal({ ...good, lines: [{ product: "Dish Soap 1L", quantity: "3" }, { product: "Green Tea 100g", quantity: "1" }] }, options),
    ).toBe("9.58");
    expect(estimatedTotal({ ...good, lines: [{ product: "Something New", quantity: "1" }] }, options)).toBeNull();
  });
});
