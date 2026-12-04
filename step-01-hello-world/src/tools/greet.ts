import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// One Zod schema per direction: it gives the TypeScript type, the runtime check
// and the JSON Schema the model reads, so the three can never disagree.
const inputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("The name of the person to greet, for example \"Ayesha\"."),
});

const outputSchema = z.object({
  greeting: z.string().describe("The full greeting sentence."),
  name: z.string().describe("The name that was greeted, after trimming spaces."),
});

export function registerGreet(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      // The description is a prompt for the model: say what the tool does and when to use it.
      description:
        "Return a short, friendly greeting for one person by name. " +
        "Use this when the user asks you to greet or say hello to someone. " +
        "It does not tell the time; use get_time for that.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true, // changes nothing anywhere
        idempotentHint: true, // the same name always gives the same greeting
        openWorldHint: false, // talks to no outside system
      },
    },
    async ({ name }) => {
      const result = { greeting: `Hello, ${name}! Welcome to Stockroom.`, name };
      // A short text summary for the model, plus structured content matching outputSchema.
      return {
        content: [{ type: "text", text: result.greeting }],
        structuredContent: result,
      };
    },
  );
}
