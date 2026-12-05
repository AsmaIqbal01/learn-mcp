import { z } from "zod";

// Note IDs look like "n_" plus 13 lowercase letters or digits, for example
// "n_0rx1pz3k9a4fq". A strict pattern stops the model inventing IDs like "1" or "latest".
export const NoteId = z
  .string()
  .regex(/^n_[0-9a-z]{13}$/, 'A note ID looks like "n_0rx1pz3k9a4fq". Use list_notes to find it.')
  .describe('The note\'s ID, as returned by list_notes or create_note, for example "n_0rx1pz3k9a4fq".');

// An enum gives the model a fixed set of choices instead of free text it could misspell.
export const NoteKind = z
  .enum(["call", "meeting", "email", "visit", "other"])
  .describe("What the note records: a phone call, a meeting, an email, a site visit, or other.");

// Length limits keep every note small enough for a model's context and for KV metadata.
export const NoteTitle = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .describe('A short title, up to 100 characters, for example "Price list by Friday".');

export const NoteBody = z
  .string()
  .trim()
  .min(1)
  .max(4000)
  .describe("The full note text, up to 4,000 characters.");

export const CustomerName = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .describe('The customer account the note is about, for example "Karachi Foods".');

// A full note, as stored in KV and returned by get_note and create_note.
export const Note = z.object({
  id: NoteId,
  title: NoteTitle,
  body: NoteBody,
  customer: CustomerName.nullable(),
  kind: NoteKind,
  createdAt: z.string().describe("When the note was created, as an ISO 8601 timestamp in UTC."),
});
export type Note = z.infer<typeof Note>;

// The short form list_notes returns: everything except the body.
export const NoteSummary = Note.omit({ body: true });
export type NoteSummary = z.infer<typeof NoteSummary>;

// What create_note needs from the caller. The server sets id and createdAt.
// strictObject rejects fields we don't store (say, "priority"), so the model is told
// instead of believing they were saved.
export const NewNote = z.strictObject({
  title: NoteTitle,
  body: NoteBody,
  customer: CustomerName.optional(),
  kind: NoteKind.default("other"),
});
export type NewNote = z.infer<typeof NewNote>;
