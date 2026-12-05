// ⚠️ A DELIBERATELY BADLY DESIGNED TOOL, kept only for comparison with create_note.
// It is NOT registered in src/server.ts, and it must never be: the model would see
// it next to create_note. See TOOL-DESIGN-COMPARISON.md for what is wrong with it.
//
// Every problem below is on purpose:
// - a vague name ("save" what?) that matches almost any request
// - no title, no description, no parameter descriptions
// - one loose "data" field that accepts any value, in any shape
// - no output schema and no annotations
// - a bare "ok" with no ID, so the model can't refer to the note afterwards
// - errors are thrown, so the raw message reaches the model

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createNote } from "../../notes/store.js";

export function registerBadSave(server: McpServer): void {
  server.registerTool(
    "save",
    {
      // z.any() is the point of this bad example: the model is told nothing about the shape.
      inputSchema: z.object({ data: z.any() }),
    },
    async ({ data }) => {
      // Guess what the caller meant: a string, an object with some text in it, or anything else.
      const text = typeof data === "string" ? data : JSON.stringify(data ?? "");
      await createNote({ title: text.slice(0, 30) || "untitled", body: text || "(empty)", kind: "other" });
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
