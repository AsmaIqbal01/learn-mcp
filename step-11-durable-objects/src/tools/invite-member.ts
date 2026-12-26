import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { inviteMember } from "../auth/companies.js";
import { ROLES } from "../auth/options.js";
import type { TenantContext } from "../tenant/context.js";
import { adminOnly, storeFailure, toolError } from "./tool-error.js";
import { writeLimit } from "./write-limit.js";

const inputSchema = z.strictObject({
  email: z
    .email("Give the person's email address, for example amna@bluebell.example.")
    .max(254)
    .transform((email) => email.toLowerCase())
    .describe("The email address of the person to invite. They must sign in with this exact address to accept."),
  role: z.enum(ROLES).default("member").describe('Their role once they join: "member" (the default) or "admin".'),
});

const outputSchema = z.object({
  email: z.string(),
  role: z.enum(ROLES),
  acceptUrl: z.string().describe("The link the admin sends the person. The server sends no email itself."),
  expiresAt: z.string().describe("When the link stops working, as an ISO 8601 date and time."),
  reused: z.boolean().describe("True if an open invitation for this email and role already existed and is returned again."),
});

export function registerInviteMember(server: McpServer, caller: TenantContext): void {
  server.registerTool(
    "invite_member",
    {
      title: "Invite a member",
      description:
        "Invite someone to the user's company by email, as a member or an admin, and get a link for them. The " +
        "server sends no email: give the link to the user to send to the person. The person opens it, signs in " +
        "(or creates an account) with that same email, and accepts. Only company admins may use this; for anyone " +
        "else it returns a permission error.",
      inputSchema,
      outputSchema,
      // Creates an invitation, deletes nothing. Asking again for the same email and role
      // returns the same open invitation instead of a second one.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ email, role }) => {
      const limited = await writeLimit(caller, "invite_member");
      if (limited) return limited;

      const refused = adminOnly(caller, "invite people");
      if (refused) return refused;

      let result;
      try {
        result = await inviteMember(caller, email, role);
      } catch (error) {
        return storeFailure("invite_member", error, "The invitation could not be created just now. Try again in a moment.");
      }
      if (!result.ok) return toolError(`${email} is already a member of this company, so there's nothing to invite.`);

      const acceptUrl = `${env.BETTER_AUTH_URL}/accept-invitation?id=${encodeURIComponent(result.invitationId)}`;
      const structured = {
        email: result.email,
        role: result.role,
        acceptUrl,
        expiresAt: result.expiresAt,
        reused: result.reused,
      };
      return {
        content: [
          {
            type: "text",
            text:
              `${result.reused ? "An invitation was already open" : "Invited"} ${email} as ${role}. ` +
              `Send them this link yourself (it works until ${result.expiresAt}): ${acceptUrl}\n` +
              "They must sign in with that same email address to accept.",
          },
        ],
        structuredContent: structured,
      };
    },
  );
}
