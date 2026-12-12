import { env } from "cloudflare:workers";
import { z } from "zod";
import { companyQuery, companyTransaction } from "../sales/db.js";
import type { TenantContext } from "../tenant/context.js";
import { tenantKey } from "../tenant/names.js";

// A company's own settings (migration 0010): the source of truth is Neon, in the
// company's own database and under row-level security, and Workers KV keeps a copy for a
// few minutes under org:<orgId>:settings, so most calls don't need the database.
//
// KV fits: the settings are small, read often and changed rarely, and a few seconds of
// staleness after a change is acceptable (a copy elsewhere in the world can lag up to
// about a minute after the key is deleted). Neon stays the only place they are written.

export const CompanySettings = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/).describe("The company's currency, as an ISO 4217 code such as USD or PKR."),
  fiscalYearStartMonth: z.number().int().min(1).max(12).describe("The month the fiscal year starts: 1 = January ... 12 = December."),
  salesThreshold: z
    .string()
    .regex(/^\d+\.\d{2}$/)
    .describe('The sales amount the company watches for, in its currency, such as "5000.00".'),
  updatedAt: z.string().describe("When they last changed, as an ISO 8601 date and time."),
});
export type CompanySettings = z.infer<typeof CompanySettings>;

// What an admin may change. Every field is optional, so one can be changed alone.
export interface SettingsChange {
  currency?: string;
  fiscalYearStartMonth?: number;
  salesThreshold?: number;
}

// How long KV keeps a copy. Updates delete the copy straight away, so this only bounds
// how stale a copy can get if a delete were ever missed.
const CACHE_SECONDS = 300;

type Row = { currency: string; fiscal_year_start_month: number; sales_threshold: string; updated_at: Date };

function fromRow(row: Row): CompanySettings {
  return CompanySettings.parse({
    currency: row.currency,
    fiscalYearStartMonth: row.fiscal_year_start_month,
    salesThreshold: row.sales_threshold,
    updatedAt: new Date(row.updated_at).toISOString(),
  });
}

function cacheKey(ctx: Pick<TenantContext, "orgId">): string {
  return tenantKey(ctx, "settings");
}

// The company's settings, or null if none have been set yet.
export async function getSettings(ctx: Pick<TenantContext, "orgId" | "database">): Promise<CompanySettings | null> {
  // A cached copy is checked against the schema like anything else read from outside;
  // anything unexpected is ignored and read again from Neon.
  const cached = CompanySettings.safeParse(await env.CACHE.get(cacheKey(ctx), "json"));
  if (cached.success) return cached.data;

  const [row] = await companyQuery<Row>(
    ctx,
    `select currency, fiscal_year_start_month, sales_threshold::text as sales_threshold, updated_at
     from company_settings where org_id = $1`,
  );
  if (row === undefined) return null; // nothing cached: "not set" must not stick for minutes
  const settings = fromRow(row);
  await env.CACHE.put(cacheKey(ctx), JSON.stringify(settings), { expirationTtl: CACHE_SECONDS });
  return settings;
}

export class SettingsIncomplete extends Error {}

// Writes a change to Neon, then deletes the cached copy, so the next read sees it.
// A company with no settings yet must set all three at once: there is no default to fill
// the rest from.
export async function updateSettings(
  ctx: Pick<TenantContext, "orgId" | "userId" | "database">,
  change: SettingsChange,
): Promise<CompanySettings> {
  const params = [change.currency ?? null, change.fiscalYearStartMonth ?? null, change.salesThreshold ?? null, ctx.userId];
  const row = await companyTransaction(ctx, async (query) => {
    // Change what was given, keep the rest.
    const [updated] = await query<Row>(
      `update company_settings set
         currency                = coalesce($2, currency),
         fiscal_year_start_month = coalesce($3, fiscal_year_start_month),
         sales_threshold         = coalesce($4, sales_threshold),
         updated_at              = now(),
         updated_by              = $5
       where org_id = $1
       returning currency, fiscal_year_start_month, sales_threshold::text as sales_threshold, updated_at`,
      params,
    );
    if (updated !== undefined) return updated;

    // No row yet: the first settings need all three values.
    if (params.slice(0, 3).some((value) => value === null)) {
      throw new SettingsIncomplete("This company has no settings yet, so set all three at once.");
    }
    const [inserted] = await query<Row>(
      `insert into company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
       values ($1, $2, $3, $4, $5)
       returning currency, fiscal_year_start_month, sales_threshold::text as sales_threshold, updated_at`,
      params,
    );
    return inserted!;
  });
  // Cleared after the write has committed. If the delete failed, the copy would expire
  // within CACHE_SECONDS; the error still reaches the tool, which says to check again.
  await env.CACHE.delete(cacheKey(ctx));
  return fromRow(row);
}
