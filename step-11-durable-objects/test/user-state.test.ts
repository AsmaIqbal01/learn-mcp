import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { type BeginResult, DRAFT_TTL_MS, MAX_DRAFT_ITEMS, MAX_QUANTITY, userState, type UserState, WRITE_LIMIT, WRITE_WINDOW_MS } from "../src/state/user-state.js";

// The UserState object's own rules, called directly: adding, the submit lock, the rate limit and expiry.
// No database: test/draft-order.test.ts covers the tools and the order in Postgres.

const EMAIL = "stock@bluebellpharmacy.example";
const SOAP = { product: "Dish Soap 1L", quantity: 3 };

// A new person each time, so every test starts with no draft.
const someone = () => userState({ orgId: "draftCo", userId: crypto.randomUUID() });

function ready(result: BeginResult) {
  if (result.status !== "ready") throw new Error(`expected a ticket, got ${JSON.stringify(result)}`);
  return result;
}

// As if a minute had passed with no word from the Worker.
const expireLock = (state: ReturnType<typeof someone>) =>
  runInDurableObject(state, (_object: UserState, { storage }) => {
    storage.sql.exec("update draft set locked_until = 1");
  });

describe("adding to a draft", () => {
  it("adds up quantities, ignoring case, and keeps the customer when only items arrive", async () => {
    const state = someone();
    await state.addToDraft({ customerEmail: EMAIL, items: [SOAP] });
    await state.addToDraft({ items: [{ product: "dish soap 1l", quantity: 2 }, { product: "Green Tea 100g", quantity: 1 }] });
    expect(await state.getDraft()).toMatchObject({
      customerEmail: EMAIL,
      items: [{ product: "Dish Soap 1L", quantity: 5 }, { product: "Green Tea 100g", quantity: 1 }],
    });
  });

  it("loses nothing when many adds arrive at once", async () => {
    const state = someone();
    await Promise.all(Array.from({ length: 25 }, () => state.addToDraft({ items: [{ product: "Dish Soap 1L", quantity: 1 }] })));
    expect((await state.getDraft())!.items).toEqual([{ product: "Dish Soap 1L", quantity: 25 }]);
  });

  it("refuses a change over a limit as a whole, writing none of it", async () => {
    const state = someone();
    await state.addToDraft({ items: [SOAP] });
    const before = await state.getDraft();
    expect(await state.addToDraft({ customerEmail: EMAIL, items: [{ product: "New", quantity: 1 }, { ...SOAP, quantity: MAX_QUANTITY }] })).toEqual({
      status: "too_many_units",
      product: SOAP.product,
    });
    const many = Array.from({ length: MAX_DRAFT_ITEMS }, (_, i) => ({ product: `Product ${i}`, quantity: 1 }));
    expect(await state.addToDraft({ items: many })).toEqual({ status: "too_many_items" });
    expect(await state.getDraft()).toEqual(before);
  });
});

describe("the submit lock", () => {
  async function drafted() {
    const state = someone();
    await state.addToDraft({ customerEmail: EMAIL, items: [SOAP] });
    return state;
  }

  it("says what a draft still needs, and locks nothing", async () => {
    const state = someone();
    expect(await state.beginSubmit()).toEqual({ status: "empty" });
    await state.addToDraft({ items: [SOAP] });
    expect(await state.beginSubmit()).toEqual({ status: "incomplete", missing: ["a customer email"] });
    expect((await state.addToDraft({ customerEmail: EMAIL, items: [] })).status).toBe("ok");
  });

  it("gives simultaneous submits one ticket, and refuses changes while it is out", async () => {
    const state = await drafted();
    const results = await Promise.all(Array.from({ length: 10 }, () => state.beginSubmit()));
    expect(results.filter((r) => r.status === "ready")).toHaveLength(1);
    expect(results.filter((r) => r.status === "locked")).toHaveLength(9);
    expect(await state.addToDraft({ items: [SOAP] })).toMatchObject({ status: "locked", lock: { reason: "submitting" } });
    expect(await state.clearDraft()).toMatchObject({ status: "locked", lock: { reason: "submitting" } });
  });

  it("clears the draft when the order is saved", async () => {
    const state = await drafted();
    await state.finishSubmit(ready(await state.beginSubmit()).ticket);
    expect(await state.getDraft()).toBeNull();
  });

  it("unlocks the draft when nothing was saved, and the next submit is a new one", async () => {
    const state = await drafted();
    const first = ready(await state.beginSubmit()).ticket;
    await state.releaseSubmit(first, "not_saved");
    expect((await state.addToDraft({ items: [SOAP] })).status).toBe("ok");
    expect(ready(await state.beginSubmit()).ticket.submissionId).not.toBe(first.submissionId);
  });

  it("keeps the ID and refuses changes when the outcome is unknown, until submitted again or cleared", async () => {
    const state = await drafted();
    const first = ready(await state.beginSubmit()).ticket;
    await state.releaseSubmit(first, "unknown");
    expect(await state.addToDraft({ items: [SOAP] })).toEqual({ status: "locked", lock: { reason: "unfinished" } });
    const second = ready(await state.beginSubmit()).ticket;
    expect(second.submissionId).toBe(first.submissionId);
    await state.releaseSubmit(second, "unknown");
    expect(await state.clearDraft()).toEqual({ status: "ok", cleared: true, mayHaveBeenOrdered: true });
    expect(await state.getDraft()).toBeNull();
  });

  it("reuses the ID after a lock runs out, and ignores the older attempt's late answer", async () => {
    const state = await drafted();
    const first = ready(await state.beginSubmit()).ticket;
    await expireLock(state);
    const second = ready(await state.beginSubmit()).ticket;
    expect(second.submissionId).toBe(first.submissionId);
    await state.releaseSubmit(first, "not_saved");
    expect(await state.beginSubmit()).toMatchObject({ status: "locked", lock: { reason: "submitting" } });
  });
});

describe("the write limit", () => {
  // Records calls made this many milliseconds ago.
  const past = (state: ReturnType<typeof someone>, ...ages: number[]) =>
    runInDurableObject(state, (_object: UserState, { storage }) => {
      for (const age of ages) storage.sql.exec("insert into write_calls (called_at) values (?)", Date.now() - age);
    });
  const take = (state: ReturnType<typeof someone>, times: number) =>
    Promise.all(Array.from({ length: times }, () => state.takeWrite()));

  it("lets exactly 20 of 100 simultaneous calls through", async () => {
    // All sent before any is answered, so they really do wait at the object together.
    const results = await take(someone(), 100);
    expect(WRITE_LIMIT).toBe(20);
    expect(results.filter((r) => r.allowed)).toHaveLength(20);
    for (const result of results) {
      if (result.allowed) continue;
      expect(result.retryAfterSeconds).toBeGreaterThan(50);
      expect(result.retryAfterSeconds).toBeLessThanOrEqual(60);
    }
  });

  it("rolls: a place opens as each old call passes 60 seconds, not all at once", async () => {
    const state = someone();
    // 5 calls just outside the window, 18 inside it: 2 places left.
    await past(state, ...Array(5).fill(WRITE_WINDOW_MS + 1), ...Array(18).fill(30_000));
    expect((await take(state, 10)).filter((r) => r.allowed)).toHaveLength(2);
  });

  it("says when the oldest call leaves the window", async () => {
    const state = someone();
    await past(state, 45_000, ...Array(19).fill(1_000));
    const result = await state.takeWrite();
    if (result.allowed) throw new Error("expected a refusal");
    expect(result.retryAfterSeconds).toBeGreaterThanOrEqual(14);
    expect(result.retryAfterSeconds).toBeLessThanOrEqual(15);
  });

  it("doesn't count refused calls, so trying early never makes the wait longer", async () => {
    const state = someone();
    await take(state, 60);
    const recorded = await runInDurableObject(state, (_object: UserState, { storage }) =>
      storage.sql.exec<{ n: number }>("select count(*) as n from write_calls").one().n,
    );
    expect(recorded).toBe(20);
  });

  it("counts each person, and each of a person's companies, separately", async () => {
    const userId = crypto.randomUUID();
    await take(userState({ orgId: "limitA", userId }), 25);
    expect(await userState({ orgId: "limitA", userId }).takeWrite()).toMatchObject({ allowed: false });
    expect(await userState({ orgId: "limitB", userId }).takeWrite()).toEqual({ allowed: true });
    expect(await userState({ orgId: "limitA", userId: crypto.randomUUID() }).takeWrite()).toEqual({ allowed: true });
  });
});

describe("the 24-hour alarm", () => {
  type State = ReturnType<typeof someone>;
  const alarmOf = (state: State) => runInDurableObject(state, (_object: UserState, { storage }) => storage.getAlarm());
  // Makes the draft look as if it was last touched this long ago.
  const age = (state: State, ms: number) =>
    runInDurableObject(state, (_object: UserState, { storage }) => {
      storage.sql.exec("update draft set updated_at = ?", Date.now() - ms);
    });
  async function drafted() {
    const state = someone();
    await state.addToDraft({ customerEmail: EMAIL, items: [SOAP] });
    return state;
  }

  it("is set for 24 hours after each change, and moved on by the next one", async () => {
    const state = someone();
    expect(await alarmOf(state)).toBeNull();
    const before = Date.now();
    await state.addToDraft({ customerEmail: EMAIL, items: [] });
    const first = (await alarmOf(state))!;
    expect(first).toBeGreaterThanOrEqual(before + DRAFT_TTL_MS);
    expect(first).toBeLessThanOrEqual(Date.now() + DRAFT_TTL_MS);
    expect(DRAFT_TTL_MS).toBe(86_400_000);

    await scheduler.wait(20);
    await state.addToDraft({ items: [SOAP] });
    expect(await alarmOf(state)).toBeGreaterThan(first);
  });

  it("clears a draft untouched for 24 hours, even after the object has left memory", async () => {
    const state = await drafted();
    await age(state, DRAFT_TTL_MS);
    await evictDurableObject(state);
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect(await state.getDraft()).toBeNull();
    expect(await alarmOf(state)).toBeNull();
  });

  it("goes off by itself, with no request to wake the object", async () => {
    const state = await drafted();
    await age(state, DRAFT_TTL_MS);
    await runInDurableObject(state, (_object: UserState, { storage }) => storage.setAlarm(Date.now() + 200));
    await evictDurableObject(state);
    await scheduler.wait(1_500);
    // Nothing called the object in between. An alarm still waiting would show here.
    expect(await alarmOf(state)).toBeNull();
    expect(await state.getDraft()).toBeNull();
  });

  it("keeps a draft that isn't 24 hours old, and sets itself again for when it will be", async () => {
    const state = await drafted();
    await age(state, DRAFT_TTL_MS - 60_000);
    const draft = await state.getDraft();
    await runDurableObjectAlarm(state);
    expect(await state.getDraft()).toEqual(draft);
    expect(await alarmOf(state)).toBe(Date.parse(draft!.updatedAt) + DRAFT_TTL_MS);
  });

  it("is safe to run again: a repeat never touches a draft started since", async () => {
    const state = await drafted();
    await age(state, DRAFT_TTL_MS);
    const again = () => runInDurableObject(state, (object: UserState) => object.alarm());
    await again();
    await again();
    expect(await state.getDraft()).toBeNull();

    await state.addToDraft({ items: [{ product: "New Product", quantity: 1 }] });
    await again();
    expect((await state.getDraft())!.items).toEqual([{ product: "New Product", quantity: 1 }]);
  });

  it("never takes a draft away from a submit in progress, and gives an unfinished one a new day", async () => {
    const state = await drafted();
    await age(state, DRAFT_TTL_MS);
    // The user submits just before the alarm goes off.
    const { ticket } = ready(await state.beginSubmit());
    await runDurableObjectAlarm(state);
    expect(await state.getDraft()).not.toBeNull();
    await state.releaseSubmit(ticket, "unknown");
    await runDurableObjectAlarm(state);
    expect(ready(await state.beginSubmit()).ticket.submissionId).toBe(ticket.submissionId);
  });

  it("leaves the write limit's count alone", async () => {
    const state = await drafted();
    await Promise.all(Array.from({ length: WRITE_LIMIT }, () => state.takeWrite()));
    await age(state, DRAFT_TTL_MS);
    await runDurableObjectAlarm(state);
    expect(await state.takeWrite()).toMatchObject({ allowed: false });
  });
});
