import { env } from "cloudflare:workers";
import type { Identity } from "../auth/identity.js";
import { Note, NoteSummary, type NewNote } from "./schema.js";

// The only file that talks to Workers KV. Tools call these functions, so the storage
// can change later (it moves to Postgres in step 5) without touching any tool.
//
// Why KV and not a variable in memory: Cloudflare runs many copies of this Worker and
// may answer each call from a different one, so a note kept in one copy's memory would
// be missing from the next call. Every copy reads the same KV namespace.

// Whose notes: the company and the user, both from the verified token (never from a tool
// argument). Every key starts with them, so a lookup or a list can only ever reach this
// user's notes in this company:
//
//   org:<orgId>:user:<userId>:note:<noteId>
//
// Another user's note has a different key, so get_note with their note ID finds nothing.
export type Owner = Pick<Identity, "orgId" | "userId">;

function prefixFor(owner: Owner): string {
  return `org:${owner.orgId}:user:${owner.userId}:note:`;
}

function keyFor(owner: Owner, id: string): string {
  return `${prefixFor(owner)}${id}`;
}

// KV lists keys in alphabetical order. Building the ID from a countdown timestamp makes
// newer notes sort first, so list_notes shows the newest notes on its first page.
//
// A worked example with small numbers: if MAX_TIME were 1000, a note made at time 200
// gets countdown 800 and a note made later, at time 300, gets 700. The later note has
// the smaller countdown, so it sorts first. padStart keeps every countdown 9 characters
// long, so alphabetical order matches number order.
const MAX_TIME = 36 ** 9 - 1; // the largest 9-character base-36 number, far in the future

function newNoteId(now: number): string {
  const countdown = (MAX_TIME - now).toString(36).padStart(9, "0");
  const random = Array.from(crypto.getRandomValues(new Uint8Array(4)), (byte) =>
    (byte % 36).toString(36),
  ).join("");
  return `n_${countdown}${random}`;
}

export async function createNote(owner: Owner, input: NewNote): Promise<Note> {
  const now = Date.now();
  const note: Note = {
    id: newNoteId(now),
    title: input.title,
    body: input.body,
    customer: input.customer ?? null,
    kind: input.kind,
    createdAt: new Date(now).toISOString(),
  };
  const { body: _body, ...summary } = note;
  // The summary also goes in the key's metadata, so list_notes can show titles
  // without reading every note (metadata is limited to 1,024 bytes, hence the length limits).
  await env.NOTES.put(keyFor(owner, note.id), JSON.stringify(note), { metadata: summary });
  return note;
}

export async function getNote(owner: Owner, id: string): Promise<Note | null> {
  const stored = await env.NOTES.get(keyFor(owner, id), "json");
  // Parse what comes back instead of trusting it, in case its shape ever changes.
  return stored === null ? null : Note.parse(stored);
}

export interface NotePage {
  notes: NoteSummary[];
  nextCursor: string | null;
}

export async function listNotes(owner: Owner, limit: number, cursor?: string): Promise<NotePage> {
  // Only this owner's prefix. A cursor from another user's list can't widen it: KV
  // still applies this prefix to every page.
  const page = await env.NOTES.list({ prefix: prefixFor(owner), limit, cursor });
  const notes = page.keys.flatMap((key) => {
    const parsed = NoteSummary.safeParse(key.metadata);
    return parsed.success ? [parsed.data] : []; // skip a key with missing metadata
  });
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}

// Returns the deleted note, or null if there was no note with that ID.
export async function deleteNote(owner: Owner, id: string): Promise<Note | null> {
  const note = await getNote(owner, id);
  if (note === null) return null;
  await env.NOTES.delete(keyFor(owner, id));
  return note;
}
