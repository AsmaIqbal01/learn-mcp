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
        updated_at integer not null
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
