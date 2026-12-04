import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const DEFAULT_TIMEZONE = "UTC";

const inputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "An IANA timezone name such as \"Asia/Karachi\" or \"America/New_York\". " +
        "Pass the user's timezone when you know it. Defaults to UTC.",
    ),
});

const outputSchema = z.object({
  timezone: z.string().describe("The IANA timezone the time is given in."),
  localTime: z.string().describe("The current date and time in that timezone, written for people."),
  iso: z.string().describe("The same moment as an ISO 8601 timestamp in UTC."),
});

// Intl throws a RangeError for a name it doesn't know, so this is our validity check.
function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function registerGetTime(server: McpServer): void {
  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time in a given IANA timezone (UTC if none is given). " +
        "Use this when the user asks what time or date it is, here or in a city or region; " +
        "convert a city to its IANA timezone first, for example Lahore to \"Asia/Karachi\".",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: false, // the answer changes every second
        openWorldHint: false,
      },
    },
    async ({ timezone = DEFAULT_TIMEZONE }) => {
      if (!isValidTimezone(timezone)) {
        // A recoverable error: isError tells the model the call failed and the text says how to fix it.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text:
                `"${timezone}" is not a valid IANA timezone. ` +
                "Use a name like \"Asia/Karachi\", \"Europe/London\" or \"UTC\", then call get_time again.",
            },
          ],
        };
      }

      const now = new Date();
      // "medium" leaves out the zone name ("UTC", "GMT+5"), because the text below
      // already names the timezone; "long" would read "22:07:31 UTC in UTC".
      const localTime = new Intl.DateTimeFormat("en-GB", {
        timeZone: timezone,
        dateStyle: "full",
        timeStyle: "medium",
      }).format(now);
      const result = { timezone, localTime, iso: now.toISOString() };

      return {
        content: [{ type: "text", text: `It is ${localTime} in ${timezone}.` }],
        structuredContent: result,
      };
    },
  );
}
