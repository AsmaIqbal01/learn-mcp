import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { userState, type UserState } from "../../src/state/user-state.js";

// The UserState Durable Object across companies (TENANCY.md). Its name is the only thing
// that separates two people's state, so these tests aim at the name.

const USER = "sameUser1";
const inA = { orgId: "companyA1", userId: USER };
const inB = { orgId: "companyB2", userId: USER };

// Writes straight into one object's storage: the draft tools come in the next instruction.
async function plant(who: { orgId: string; userId: string }, email: string, product: string) {
  await runInDurableObject(userState(who), (_object: UserState, { storage }) => {
    storage.sql.exec("insert or replace into draft (id, customer_email, updated_at) values (1, ?, ?)", email, Date.now());
    storage.sql.exec("insert into draft_items (product_key, product, quantity) values (?, ?, 3)", product.toLowerCase(), product);
    storage.sql.exec("insert into write_calls (called_at) values (?)", Date.now());
  });
}

const writeCalls = (who: { orgId: string; userId: string }) =>
  runInDurableObject(userState(who), (_object: UserState, { storage }) =>
    storage.sql.exec<{ n: number }>("select count(*) as n from write_calls").one().n,
  );

describe("cross-tenant: the UserState Durable Object", () => {
  it("gives the same user ID in two companies two objects that share nothing", async () => {
    expect(userState(inA).id.equals(userState(inB).id)).toBe(false);

    await plant(inA, "secret-a@example.com", "Secret Product A");
    expect(await userState(inB).getDraft()).toBeNull();
    expect(await writeCalls(inB)).toBe(0);

    // And the other way round: B's own state arrives in B and leaves A's as it was.
    await plant(inB, "secret-b@example.com", "Secret Product B");
    expect(await userState(inA).getDraft()).toMatchObject({
      customerEmail: "secret-a@example.com",
      items: [{ product: "Secret Product A", quantity: 3 }],
    });
    expect(await userState(inB).getDraft()).toMatchObject({
      customerEmail: "secret-b@example.com",
      items: [{ product: "Secret Product B", quantity: 3 }],
    });
    expect(await writeCalls(inA)).toBe(1);
  });

  it("gives two people in one company two objects", async () => {
    const colleague = { orgId: "companyC3", userId: "colleague2" };
    await plant({ orgId: "companyC3", userId: USER }, "mine@example.com", "Mine");
    expect(await userState(colleague).getDraft()).toBeNull();
  });

  it("finds the same draft again after the object has left memory", async () => {
    const who = { orgId: "companyD4", userId: USER };
    await plant(who, "kept@example.com", "Kept Product");
    await evictDurableObject(userState(who));
    expect(await userState(who).getDraft()).toMatchObject({ customerEmail: "kept@example.com" });
  });

  it("refuses IDs built to make the name read as someone else's", () => {
    expect(() => userState({ orgId: "companyA1:user:sameUser1", userId: "x" })).toThrow();
    expect(() => userState({ orgId: "companyA1", userId: "x:org:companyB2" })).toThrow();
    expect(() => userState({ orgId: "", userId: USER })).toThrow();
  });
});
