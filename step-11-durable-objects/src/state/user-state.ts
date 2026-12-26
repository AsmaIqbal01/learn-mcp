import { DurableObject, env } from "cloudflare:workers";
import type { TenantContext } from "../tenant/context.js";
import { tenantObjectName } from "../tenant/names.js";

// UserState: one small object per person per company, holding what must be exact from one
// call to the next: the order they are drafting and their recent write calls. It is
// application state, not an MCP session: /mcp stays stateless, and the same person gets the
// same object from any chat, in Claude or ChatGPT.
//
// Business records don't belong here. A draft becomes an order only when it is saved in Neon.

export interface DraftItem {
  product: string;
  quantity: number;
}

export interface Draft {
  customerEmail: string | null;
  items: DraftItem[];
  updatedAt: string; // ISO 8601
}

// The same limits as create_order (src/tools/create-order.ts), so a full draft can be submitted.
export const MAX_DRAFT_ITEMS = 50;
export const MAX_QUANTITY = 10_000;

// How long one submit may hold the draft. Far longer than saving an order takes; it only matters
// if the Worker stops before it can say how the submit ended.
export const LOCK_MS = 60_000;

// How many write-tool calls one person may make in one company in any 60 seconds. A rolling
// window, not a count that resets each minute: that would let 40 through around the reset.
export const WRITE_LIMIT = 20;
export const WRITE_WINDOW_MS = 60_000;

export type WriteResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

// How long a draft is kept after it was last changed or submitted. Looking at it doesn't count.
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

// Why the draft can't be changed: a submit is running, or one ended without a clear result.
export type DraftLock = { reason: "submitting"; retryAfterSeconds: number } | { reason: "unfinished" };

// One submit attempt. The submission ID stays with the draft until its outcome is known, so
// every retry carries the same one; lockedUntil tells one attempt from the next.
export interface SubmitTicket {
  submissionId: string;
  lockedUntil: number;
}

export type AddResult =
  | { status: "ok"; draft: Draft }
  | { status: "locked"; lock: DraftLock }
  | { status: "too_many_items" }
  | { status: "too_many_units"; product: string };

export type ClearResult =
  | { status: "ok"; cleared: boolean; mayHaveBeenOrdered: boolean }
  | { status: "locked"; lock: DraftLock };

export type BeginResult =
  | { status: "ready"; ticket: SubmitTicket; customerEmail: string; items: DraftItem[] }
  | { status: "locked"; lock: DraftLock }
  | { status: "empty" }
  | { status: "incomplete"; missing: string[] };

// Every method below is synchronous from start to finish: no await between reading and writing.
// So no other call can slip in halfway, and all of a method's writes are saved together.
export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // The constructor runs every time the object wakes up, so creating the tables must be safe
    // to repeat. sql.exec is synchronous: the tables exist before any call is handled.
    ctx.storage.sql.exec(`
      -- At most one draft: the check allows only the row with id 1.
      create table if not exists draft (
        id integer primary key check (id = 1),
        customer_email text,
        updated_at integer not null,
        -- Set while a submit is running or its outcome is unknown (see beginSubmit).
        submission_id text,
        locked_until integer
      );
      -- product_key is the name in lower case, so "Dish Soap" and "dish soap" are one line.
      create table if not exists draft_items (
        product_key text primary key,
        product text not null,
        quantity integer not null check (quantity > 0)
      );
      -- When each recent write call was made (milliseconds), for the rate limit.
      create table if not exists write_calls (
        id integer primary key autoincrement,
        called_at integer not null
      );
    `);
  }

  // The current draft, or null if there is none. Prices are left out on purpose: they come
  // from the catalog when the order is saved.
  getDraft(): Draft | null {
    const sql = this.ctx.storage.sql;
    const [draft] = sql
      .exec<{ customer_email: string | null; updated_at: number }>("select customer_email, updated_at from draft where id = 1")
      .toArray();
    if (!draft) return null;
    const items = sql
      .exec<{ product: string; quantity: number }>("select product, quantity from draft_items order by rowid")
      .toArray();
    return { customerEmail: draft.customer_email, items, updatedAt: new Date(draft.updated_at).toISOString() };
  }

  // Adds to the draft, starting one if there is none. All of it is added, or none.
  addToDraft(change: { customerEmail?: string; items: DraftItem[] }): AddResult {
    const lock = this.lock();
    if (lock) return { status: "locked", lock };

    // Work the whole change out first, so a refused one has written nothing.
    const quantities = new Map((this.getDraft()?.items ?? []).map((item) => [item.product.toLowerCase(), item.quantity]));
    for (const { product, quantity } of change.items) {
      const total = (quantities.get(product.toLowerCase()) ?? 0) + quantity;
      if (total > MAX_QUANTITY) return { status: "too_many_units", product };
      quantities.set(product.toLowerCase(), total);
    }
    if (quantities.size > MAX_DRAFT_ITEMS) return { status: "too_many_items" };

    const sql = this.ctx.storage.sql;
    const now = Date.now();
    sql.exec(
      `insert into draft (id, customer_email, updated_at) values (1, ?, ?)
       on conflict (id) do update set customer_email = coalesce(excluded.customer_email, customer_email), updated_at = excluded.updated_at`,
      change.customerEmail ?? null,
      now,
    );
    this.expireAfter(now);
    for (const { product } of change.items) {
      const key = product.toLowerCase();
      sql.exec(
        `insert into draft_items (product_key, product, quantity) values (?, ?, ?)
         on conflict (product_key) do update set quantity = excluded.quantity`,
        key,
        product,
        quantities.get(key)!,
      );
    }
    return { status: "ok", draft: this.getDraft()! };
  }

  // Throws the draft away. Refused while a submit is running, but allowed after one that ended
  // without a clear result, or a draft that can never be saved would be stuck for good.
  clearDraft(): ClearResult {
    const lock = this.lock();
    if (lock?.reason === "submitting") return { status: "locked", lock };
    const cleared = this.getDraft() !== null;
    this.deleteDraft();
    return { status: "ok", cleared, mayHaveBeenOrdered: lock !== null };
  }

  // Step 1 of a submit: checks the draft is complete, locks it and hands out a ticket. Two
  // submits at the same moment both land here, one after the other, and only the first gets one.
  beginSubmit(): BeginResult {
    const draft = this.getDraft();
    if (!draft) return { status: "empty" };
    const lock = this.lock();
    if (lock?.reason === "submitting") return { status: "locked", lock };

    const missing = [...(draft.customerEmail ? [] : ["a customer email"]), ...(draft.items.length > 0 ? [] : ["at least one product"])];
    if (!draft.customerEmail || missing.length > 0) return { status: "incomplete", missing };

    // An unfinished submit's ID is used again: its order may already be saved under it.
    const now = Date.now();
    const ticket: SubmitTicket = {
      submissionId: this.submission()?.submission_id ?? crypto.randomUUID(),
      lockedUntil: now + LOCK_MS,
    };
    // A submit counts as touching the draft, so it can't expire while its order is being saved, and
    // after a failure the user has a full day to try again.
    this.ctx.storage.sql.exec(
      "update draft set submission_id = ?, locked_until = ?, updated_at = ? where id = 1",
      ticket.submissionId,
      ticket.lockedUntil,
      now,
    );
    this.expireAfter(now);
    return { status: "ready", ticket, customerEmail: draft.customerEmail, items: draft.items };
  }

  // Step 3 when the order is saved: the draft has become an order, so it goes. Any attempt with
  // this submission ID may say so, because they all mean the same order.
  finishSubmit(ticket: SubmitTicket): void {
    if (this.submission()?.submission_id === ticket.submissionId) this.deleteDraft();
  }

  // Step 3 when it isn't. "not_saved" unlocks the draft for editing. "unknown" lets the user try
  // again at once but keeps the ID, and with it the block on editing. A late answer from an
  // attempt whose lock ran out is ignored: a newer attempt holds the draft now.
  releaseSubmit(ticket: SubmitTicket, outcome: "not_saved" | "unknown"): void {
    this.ctx.storage.sql.exec(
      `update draft set locked_until = null${outcome === "not_saved" ? ", submission_id = null" : ""}
       where id = 1 and submission_id = ? and locked_until = ?`,
      ticket.submissionId,
      ticket.lockedUntil,
    );
  }

  // Counts one write call, or refuses it. Counting and recording happen with no await between
  // them, so calls that arrive together can't all read the same count and all pass. A refused
  // call isn't recorded, so trying too early doesn't push the next free moment further away.
  takeWrite(): WriteResult {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    sql.exec("delete from write_calls where called_at <= ?", now - WRITE_WINDOW_MS);
    const { n, oldest } = sql
      .exec<{ n: number; oldest: number | null }>("select count(*) as n, min(called_at) as oldest from write_calls")
      .one();
    if (n >= WRITE_LIMIT) {
      // The next place opens when the oldest call leaves the window.
      return { allowed: false, retryAfterSeconds: Math.ceil(((oldest ?? now) + WRITE_WINDOW_MS - now) / 1000) };
    }
    sql.exec("insert into write_calls (called_at) values (?)", now);
    return { allowed: true };
  }

  // Runs by itself when the alarm goes off, even if nobody has called for a day: Cloudflare loads
  // the object, runs its constructor, then this. It only ever deletes this person's own unfinished
  // draft, so there is no role to re-check.
  //
  // An alarm can run more than once, and one set for an earlier draft can go off during a newer
  // one. So being woken proves nothing: the draft's own age decides. Running it again finds
  // no draft, or one that is still too young, and deletes nothing.
  async alarm(): Promise<void> {
    const draft = this.submission();
    if (!draft) return;
    if (draft.updated_at + DRAFT_TTL_MS > Date.now()) {
      this.expireAfter(draft.updated_at);
      return;
    }
    this.deleteDraft();
  }

  // Sets the alarm for a day after this moment. An object has one alarm, and setting it again
  // replaces it, so every change moves it on. It needs no await: it is saved together with the
  // method's other writes, and the reply waits until they are all stored.
  //
  // Clearing or submitting a draft leaves its alarm set: it wakes once, finds nothing and stops.
  private expireAfter(touchedAt: number): void {
    void this.ctx.storage.setAlarm(touchedAt + DRAFT_TTL_MS);
  }

  private submission() {
    return this.ctx.storage.sql
      .exec<{ submission_id: string | null; locked_until: number | null; updated_at: number }>(
        "select submission_id, locked_until, updated_at from draft where id = 1",
      )
      .toArray()[0];
  }

  private lock(): DraftLock | null {
    const row = this.submission();
    if (!row?.submission_id) return null;
    const left = (row.locked_until ?? 0) - Date.now();
    return left > 0 ? { reason: "submitting", retryAfterSeconds: Math.ceil(left / 1000) } : { reason: "unfinished" };
  }

  private deleteDraft(): void {
    this.ctx.storage.sql.exec("delete from draft_items");
    this.ctx.storage.sql.exec("delete from draft");
  }
}

// The signed-in user's own object, and the only way the server reaches one.
//
// The name is the whole access check: whoever can choose it can open that person's draft. So it
// is built from the company and user IDs in the verified token, never from a tool argument,
// which the model writes and a malicious prompt could steer to someone else's ID.
export function userState(caller: Pick<TenantContext, "orgId" | "userId">): DurableObjectStub<UserState> {
  // cloudflare.config.ts names this Worker by a string, so the generated type doesn't know the
  // class. It is added here, once.
  const namespace = env.USER_STATE as DurableObjectNamespace<UserState>;
  return namespace.getByName(tenantObjectName(caller));
}
