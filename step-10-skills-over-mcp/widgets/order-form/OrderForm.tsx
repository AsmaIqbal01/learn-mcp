import { useEffect, useState, type FormEvent } from "react";
import { errorText, useStockroomApp } from "../shared/useStockroomApp.ts";
import { customerHint, estimatedTotal, initialValues, problems, toArguments, type FormValues, type OrderOptions } from "./form.ts";
import "./order-form.css";

// create_order's structuredContent (src/tools/create-order.ts, outputSchema).
interface CreatedOrder {
  order: { order_no: string; order_date: string; customer: string; total: string };
}

const today = () => new Date().toISOString().slice(0, 10);

// The order form for start_order. Pressing Create order is the user's own confirmation:
// only then does the widget call create_order, through the host, with the user's own
// connection, so the order can only go to the user's company.
export function OrderForm() {
  const { app, result, error } = useStockroomApp<OrderOptions>("Stockroom order form");
  const [values, setValues] = useState<FormValues | null>(null);
  const [saving, setSaving] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedOrder["order"] | null>(null);
  const [touched, setTouched] = useState(false);

  // A new call from the model starts a fresh form with its draft.
  useEffect(() => {
    if (result) {
      setValues(initialValues(result));
      setCreated(null);
      setSendError(null);
      setTouched(false);
    }
  }, [result]);

  if (error) return <p className="error">{error}</p>;
  if (!result || !values) return <p className="muted">Opening the order form…</p>;
  const options = result;
  const form = values;

  if (created) {
    return (
      <div className="receipt" role="status">
        <p>
          <strong>Order {created.order_no} created</strong> for {created.customer} on {created.order_date}. Total{" "}
          {created.total}.
        </p>
        <button type="button" onClick={() => { setValues(initialValues({ ...options, draft: { customerEmail: null, customerName: null, items: [] } })); setCreated(null); }}>
          Start another order
        </button>
      </div>
    );
  }

  const found = problems(form, today());
  const total = estimatedTotal(form, options);
  const hint = customerHint(form, options);

  function update(change: Partial<FormValues>) {
    setValues({ ...form, ...change });
  }
  function updateLine(index: number, change: Partial<FormValues["lines"][number]>) {
    update({ lines: form.lines.map((line, i) => (i === index ? { ...line, ...change } : line)) });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    // saving also stops a second press while the first is on its way: create_order isn't
    // idempotent, so two presses would make two orders.
    if (found.length > 0 || saving || !app) return;
    setSaving(true);
    setSendError(null);
    try {
      const response = await app.callServerTool({ name: "create_order", arguments: { ...toArguments(form) } });
      if (response.isError) {
        // The tool's own words (for example "No customer with the email ..."); nothing was saved.
        setSendError(errorText(response.content));
        return;
      }
      const order = (response.structuredContent as unknown as CreatedOrder).order;
      setCreated(order);
      // Tell the model, without a chat message, so it knows the order exists and doesn't
      // create it a second time.
      await app.updateModelContext({
        content: [
          {
            type: "text",
            text:
              `The user created order ${order.order_no} for ${order.customer} (total ${order.total}) with the order form. ` +
              "It is saved: don't call create_order for it again.",
          },
        ],
      });
    } catch {
      // A lost connection: we can't know whether the order was saved.
      setSendError("The connection dropped, so the order may or may not have been saved. Ask in the chat to check the latest orders before trying again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="order-form" onSubmit={submit} noValidate>
      <label>
        Customer
        <input
          type="email"
          list="customers"
          placeholder="customer@example.com"
          value={form.customerEmail}
          onChange={(e) => update({ customerEmail: e.target.value })}
        />
        <datalist id="customers">
          {options.customers.map((c) => (
            <option key={c.email} value={c.email}>{`${c.name}, ${c.city}`}</option>
          ))}
        </datalist>
        {hint && <span className="muted" role="status">{hint}</span>}
      </label>

      <label>
        Order date <span className="muted">(empty for today)</span>
        <input type="date" max={today()} value={form.orderDate} onChange={(e) => update({ orderDate: e.target.value })} />
      </label>

      <fieldset>
        <legend>Products</legend>
        <datalist id="products">
          {options.products.map((p) => (
            <option key={p.name} value={p.name}>{p.list_price}</option>
          ))}
        </datalist>
        {form.lines.map((line, index) => (
          <div className="line" key={index}>
            <input
              aria-label={`Product ${index + 1}`}
              list="products"
              placeholder="Product"
              value={line.product}
              onChange={(e) => updateLine(index, { product: e.target.value })}
            />
            <input
              aria-label={`Quantity ${index + 1}`}
              type="number"
              min={1}
              max={10000}
              step={1}
              value={line.quantity}
              onChange={(e) => updateLine(index, { quantity: e.target.value })}
            />
            <button
              type="button"
              aria-label={`Remove product ${index + 1}`}
              onClick={() => update({ lines: form.lines.filter((_, i) => i !== index) })}
              disabled={form.lines.length === 1}
            >
              ×
            </button>
          </div>
        ))}
        <button type="button" onClick={() => update({ lines: [...form.lines, { product: "", quantity: "1" }] })} disabled={form.lines.length >= 50}>
          Add product
        </button>
      </fieldset>

      <p className="muted">
        {total === null ? "Total: set when the order is created." : `Estimated total: ${total}, at today's catalog prices.`}
      </p>

      {touched && found.length > 0 && (
        <ul className="error">
          {found.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      {sendError && <p className="error">{sendError}</p>}

      <button type="submit" className="primary" disabled={saving}>
        {saving ? "Creating…" : "Create order"}
      </button>
    </form>
  );
}
