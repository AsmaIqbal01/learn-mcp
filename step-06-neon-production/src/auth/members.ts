import { env } from "cloudflare:workers";
import { z } from "zod";
import { ROLES } from "./options.js";

// Reads a company's members from the auth database (D1). The company ID always comes
// from the caller's verified identity, never from a tool argument, so this can only list
// the caller's own company.

export const CompanyMember = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.enum(ROLES),
  joinedAt: z.string().describe("When they joined the company, as an ISO 8601 date and time."),
});
export type CompanyMember = z.infer<typeof CompanyMember>;

export interface MemberPage {
  members: CompanyMember[];
  nextCursor: string | null;
}

// Pages with a plain offset, written as a string cursor so the model treats it as
// opaque. A company's member list is small and changes rarely, so an offset is enough.
export async function listCompanyMembers(orgId: string, limit: number, cursor?: string): Promise<MemberPage> {
  const offset = cursor === undefined ? 0 : Number(cursor);
  // One row more than asked for tells us whether another page exists.
  const { results } = await env.AUTH_DB.prepare(
    `select m."userId", u.name, u.email, m.role, m."createdAt" as "joinedAt"
       from member m join "user" u on u.id = m."userId"
      where m."organizationId" = ?1
      order by m."createdAt", m.id
      limit ?2 offset ?3`,
  )
    .bind(orgId, limit + 1, offset)
    .all<Record<string, unknown>>();

  const members = results.slice(0, limit).flatMap((row) => {
    // D1 stores Better Auth's dates as text or as a number of milliseconds.
    const joined = row.joinedAt;
    const parsed = CompanyMember.safeParse({
      ...row,
      joinedAt: new Date(typeof joined === "number" ? joined : String(joined)).toISOString(),
    });
    // Skip a row with a role this server doesn't use, rather than show it as something else.
    return parsed.success ? [parsed.data] : [];
  });
  return { members, nextCursor: results.length > limit ? String(offset + limit) : null };
}
