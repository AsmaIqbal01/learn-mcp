# Bad vs good: `save` vs `create_note`

Both tools save a note to the same KV store. The difference is only in what the model is told, and the model never sees our code: it chooses and fills in tools from their name, description and schema alone. The bad version is in `src/tools/bad-example/save.ts` and is **not registered** on the server. The good one is `src/tools/create-note.ts`.

## What the model sees

**Bad: `save`**

```json
{
  "name": "save",
  "inputSchema": {
    "type": "object",
    "properties": { "data": {} },
    "required": ["data"]
  }
}
```

**Good: `create_note`** (schema shortened)

```json
{
  "name": "create_note",
  "title": "Save an account note",
  "description": "Save a new account note, such as a call summary or a follow-up to remember (for example \"Called Ali at Karachi Foods, wants a price list on Friday\"). Use this when the user asks to save, write down or remember something. It always creates a new note and never changes an existing one. Returns the new note's ID.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "title":    { "type": "string", "minLength": 1, "maxLength": 100, "description": "A short title, up to 100 characters…" },
      "body":     { "type": "string", "minLength": 1, "maxLength": 4000, "description": "The full note text…" },
      "customer": { "type": "string", "minLength": 1, "maxLength": 80, "description": "The customer account the note is about…" },
      "kind":     { "type": "string", "enum": ["call", "meeting", "email", "visit", "other"], "default": "other", "description": "What the note records…" }
    },
    "required": ["title", "body"],
    "additionalProperties": false
  },
  "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false }
}
```

## Why the good version gets called correctly more often

| Stage | `save` | `create_note` |
| --- | --- | --- |
| **Found** | claude.ai searches tool names and the first words of descriptions for the user's words. "save" has no description, and its name doesn't say *what* it saves. | The name and description use the user's words ("note", "save", "remember", "call", the customer), so the tool search finds it. |
| **Chosen** | The model has to guess what it does. "Save" could mean save a file, a setting or a contact, so it is picked for the wrong requests, or skipped for the right ones. | The description says what it does, when to use it, and what it doesn't do (it never changes an existing note). |
| **Filled in** | `data` accepts anything: a string, an object, a number. Every model, and every call, may shape it differently, so the stored notes have no consistent title or customer. | Each field has a type, limits and a description, and `kind` has five fixed choices. Bad input is rejected with a message naming the field. |
| **After the call** | It replies "ok", with no ID and no structured result, so the model can't open, mention or delete the note it just made. | It replies with the new ID and the saved note, so the next call ("delete that note") just works. |
| **When it fails** | It throws, and the SDK passes the raw error text to the model, with no next step. | It returns a plain error that says what happened and what to try. |
| **Host safety** | No annotations, so each host must assume the worst. | Honest annotations: Claude and ChatGPT know it writes data but destroys nothing. |

## A caveat

These reasons follow from how models choose tools (book lesson 17.2), but this comparison doesn't measure anything. To see the difference yourself, register `save` on a local copy of the server, connect the MCP Inspector or a client, and send the same requests to each tool. Step 17 adds automated evals that measure tool choice properly.
