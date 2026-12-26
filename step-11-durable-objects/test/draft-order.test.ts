import { runInDurableObject } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createOrder } from "../src/sales/create-order.js";
import { userState, type UserState } from "../src/state/user-state.js";
import { signUpTestUser, type TestUser } from "./auth.js";
import { callTool, useToken } from "./mcp.js";
import { asOwner, asOwnerOf } from "./owner.js";
import { seedTestCompany } from "./sales.js";

// The draft tools through /mcp, as Claude or ChatGPT would call them, down to the order in
// Postgres. The one thing that must never happen: two orders from one draft.

const BLUEBELL = "stock@bluebellpharmacy.example";
const SOAP = [{ product: "Dish Soap 1L", quantity: 3 }];

let user: TestUser;

beforeAll(async () => {
  user = await signUpTestUser("Drafting Dana");
  await seedTestCompany(user.orgId);
  useToken(user.token);
});
// A clean start for each test: no draft, and none of the last test's calls counted (together
// they pass the rate limit, which test/rate-limit.test.ts covers).
beforeEach(async () => {
  await userState(user).clearDraft();
  await runInDurableObject(userState(user), (_object: UserState, { storage }) => {
    storage.sql.exec("delete from write_calls");
  });
});

const orders = (orgId = user.orgId) =>
  asOwnerOf(orgId, async (db) => (await db.query<{ n: number }>("select count(*)::int as n from orders where org_id = $1", [orgId])).rows[0]!.n);
const draft = async () => (await callTool("view_draft", {})).structuredContent!.draft;
const orderNo = (result: { structuredContent?: Record<string, unknown> }) => (result.structuredContent!.order as { order_no: string }).order_no;

describe("a draft order over several messages", () => {
  it("builds up, shows, submits once at catalog prices, and is gone afterwards", async () => {
    const before = await orders();
    await callTool("add_to_draft", { customerEmail: "Stock@BluebellPharmacy.example" });
    await callTool("add_to_draft", { items: [{ product: "dish soap 1l", quantity: 1 }] });
    await callTool("add_to_draft", { items: [{ product: "Dish Soap 1L", quantity: 2 }] });
    expect(await draft()).toMatchObject({ customerEmail: BLUEBELL, items: [{ quantity: 3 }] });
    expect(await orders()).toBe(before);

    const result = await callTool("submit_draft", {});
    expect(result.isError, result.content[0]!.text).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      alreadySaved: false,
      order: { customer: "Bluebell Pharmacy", items: [{ product: "Dish Soap 1L", quantity: 3, unit_price: "3.52" }], total: "10.56" },
    });
    expect(await orders()).toBe(before + 1);
    expect(await draft()).toBeNull();
    expect((await callTool("submit_draft", {})).content[0]!.text).toContain("no draft order");
    expect(await orders()).toBe(before + 1);
  });

  it("says what is missing before it submits", async () => {
    await callTool("add_to_draft", { items: SOAP });
    const result = await callTool("submit_draft", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("a customer email");
  });

  it("refuses bad input", async () => {
    for (const args of [{}, { items: [] }, { items: [{ product: "Dish Soap 1L", quantity: 0 }] }, { customerEmail: "nope" }, { items: SOAP, userId: "x" }]) {
      expect((await callTool("add_to_draft", args)).isError, JSON.stringify(args)).toBe(true);
    }
    expect(await draft()).toBeNull();
  });
});

describe("one draft never makes two orders", () => {
  beforeEach(async () => {
    await callTool("add_to_draft", { customerEmail: BLUEBELL, items: SOAP });
  });

  it("when it is submitted several times at once", async () => {
    const before = await orders();
    const results = await Promise.all(Array.from({ length: 5 }, () => callTool("submit_draft", {})));
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
    expect(await orders()).toBe(before + 1);
  });

  it("when the order was saved but the Worker stopped before clearing the draft", async () => {
    const before = await orders();
    const state = userState(user);
    // Steps 1 and 2 of a submit, then nothing, and the lock runs out.
    const begun = await state.beginSubmit();
    if (begun.status !== "ready") throw new Error("expected a ticket");
    const saved = await createOrder(
      { orgId: user.orgId, database: "HYPERDRIVE" },
      { customerEmail: begun.customerEmail, orderDate: "2026-12-01", items: begun.items, submissionId: begun.ticket.submissionId },
    );
    if (!saved.ok) throw new Error("expected an order");
    await runInDurableObject(state, (_object: UserState, { storage }) => {
      storage.sql.exec("update draft set locked_until = 1");
    });

    const edit = await callTool("add_to_draft", { items: SOAP });
    expect(edit.isError).toBe(true);
    expect(edit.content[0]!.text).toContain("submit_draft again");

    const retry = await callTool("submit_draft", {});
    // The order exactly as it was first saved, its date included.
    expect(retry.structuredContent).toEqual({ order: saved.order, alreadySaved: true });
    expect(await orders()).toBe(before + 1);
    expect(await draft()).toBeNull();
  });

  it("when two tries with one submission ID reach the database together", async () => {
    const before = await orders();
    const input = { customerEmail: BLUEBELL, orderDate: "2026-12-01", items: SOAP, submissionId: crypto.randomUUID() };
    const tries = await Promise.all([1, 2].map(() => createOrder({ orgId: user.orgId, database: "HYPERDRIVE" }, input)));
    expect(tries.map((t) => t.ok && t.alreadySaved).sort()).toEqual([false, true]);
    expect(await orders()).toBe(before + 1);
  });

  it("when the database fails: the draft is kept, and the retry makes the one order", async () => {
    // A trigger that refuses this company's order items (other test files share the database).
    const fn = `fail_draft_${user.orgId.replace(/-/g, "_")}`;
    await asOwner(async (db) => {
      await db.query(`create function public.${fn}() returns trigger language plpgsql as $$ begin raise exception 'planted failure'; end $$`);
      await db.query(
        `create trigger ${fn} before insert on order_items for each row when (new.org_id = '${user.orgId}') execute function public.${fn}()`,
      );
    });
    const before = await orders();
    try {
      const failed = await callTool("submit_draft", {});
      expect(failed.isError).toBe(true);
      expect(failed.content[0]!.text).toContain("never creates a second order");
      expect(failed.content[0]!.text).not.toContain("planted failure");
      expect(await orders()).toBe(before);
      expect(await draft()).toMatchObject({ customerEmail: BLUEBELL, items: SOAP });
    } finally {
      await asOwner(async (db) => {
        await db.query(`drop trigger if exists ${fn} on order_items`);
        await db.query(`drop function if exists public.${fn}()`);
      });
    }
    const retry = await callTool("submit_draft", {});
    expect(retry.structuredContent).toMatchObject({ alreadySaved: false });
    expect(await orders()).toBe(before + 1);
  });

  it("when a customer isn't found: the draft is kept and can be corrected", async () => {
    await callTool("add_to_draft", { customerEmail: "nobody@nowhere.example" });
    const refused = await callTool("submit_draft", {});
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("The draft is kept");
    await callTool("add_to_draft", { customerEmail: BLUEBELL });
    expect(orderNo(await callTool("submit_draft", {}))).toMatch(/^SO-/);
  });
});
