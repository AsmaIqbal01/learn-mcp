import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signUpTestUser } from "./auth.js";
import { callTool, resetNotes, rpc, useToken } from "./mcp.js";

// Every /mcp call needs a signed-in user now (step 4), so this file signs one in.
beforeAll(async () => useToken((await signUpTestUser()).token));
beforeEach(resetNotes);

afterEach(() => {
  vi.restoreAllMocks();
});

interface NoteOut {
  id: string;
  title: string;
  body: string;
  customer: string | null;
  kind: string;
}

async function create(args: Record<string, unknown>): Promise<NoteOut> {
  const result = await callTool("create_note", args);
  expect(result.isError).toBeFalsy();
  return result.structuredContent as unknown as NoteOut;
}

describe("notes tools", () => {
  it("lists exactly the four notes tools and the members tool, with honest annotations", async () => {
    const body = await rpc("tools/list");
    const tools = (body.result as { tools: { name: string; annotations: Record<string, boolean> }[] }).tools;
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool.annotations]));

    expect(Object.keys(byName).sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_company_members",
      "list_notes",
    ]);
    expect(byName.list_notes?.readOnlyHint).toBe(true);
    expect(byName.get_note?.readOnlyHint).toBe(true);
    expect(byName.create_note?.readOnlyHint).toBe(false);
    expect(byName.delete_note?.destructiveHint).toBe(true);
    expect(byName.list_company_members?.readOnlyHint).toBe(true);
  });

  it("creates, reads, lists and deletes a note", async () => {
    const note = await create({
      title: "Price list by Friday",
      body: "Called Ali at Karachi Foods. He wants our new price list by Friday.",
      customer: "Karachi Foods",
      kind: "call",
    });
    expect(note.id).toMatch(/^n_[0-9a-z]{13}$/);

    const got = await callTool("get_note", { id: note.id });
    expect(got.structuredContent).toMatchObject({ id: note.id, body: note.body, customer: "Karachi Foods" });

    const list = await callTool("list_notes", {});
    expect(list.structuredContent).toMatchObject({ notes: [{ id: note.id, title: note.title }], nextCursor: null });
    expect(list.structuredContent?.notes).toEqual([expect.not.objectContaining({ body: expect.anything() })]);

    const deleted = await callTool("delete_note", { id: note.id });
    expect(deleted.structuredContent).toEqual({ deletedId: note.id, title: note.title });

    const gone = await callTool("get_note", { id: note.id });
    expect(gone.isError).toBe(true);
    expect(gone.content[0]?.text).toContain("list_notes");
  });

  it("defaults kind to other and customer to null", async () => {
    const note = await create({ title: "Reminder", body: "Check stock levels." });
    expect(note).toMatchObject({ kind: "other", customer: null });
  });

  it("lists the newest note first and pages with a cursor", async () => {
    const first = await create({ title: "First", body: "one" });
    await new Promise((resolve) => setTimeout(resolve, 5)); // make sure the timestamps differ
    const second = await create({ title: "Second", body: "two" });

    const page1 = await callTool("list_notes", { limit: 1 });
    const content1 = page1.structuredContent as { notes: { id: string }[]; nextCursor: string | null };
    expect(content1.notes.map((n) => n.id)).toEqual([second.id]);
    expect(content1.nextCursor).not.toBeNull();

    const page2 = await callTool("list_notes", { limit: 1, cursor: content1.nextCursor });
    const content2 = page2.structuredContent as { notes: { id: string }[] };
    expect(content2.notes.map((n) => n.id)).toEqual([first.id]);
  });

  it("rejects bad input before it reaches the store", async () => {
    const badId = await callTool("get_note", { id: "latest" });
    expect(badId.isError).toBe(true);

    const badKind = await callTool("create_note", { title: "x", body: "y", kind: "lunch" });
    expect(badKind.isError).toBe(true);

    const tooMany = await callTool("list_notes", { limit: 500 });
    expect(tooMany.isError).toBe(true);
  });

  it("returns a recoverable error when deleting a note that doesn't exist", async () => {
    const result = await callTool("delete_note", { id: "n_0000000000000" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("nothing was deleted");
  });

  it("rejects fields it doesn't store, instead of silently dropping them", async () => {
    const result = await callTool("create_note", { title: "x", body: "y", priority: "high" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("priority");
  });

  it("tells an empty notebook apart from an empty page after a cursor", async () => {
    const empty = await callTool("list_notes", {});
    expect(empty.content[0]?.text).toContain("no notes yet");

    await create({ title: "One", body: "one" });
    const madeUp = await callTool("list_notes", { cursor: "page2" });
    expect(madeUp.content[0]?.text).not.toContain("no notes yet");
    expect(madeUp.content[0]?.text).toContain("without a cursor");
  });

  it("turns a store failure into a plain, recoverable error without internal details", async () => {
    vi.spyOn(env.NOTES, "put").mockRejectedValue(new Error("KV internal error 10001 at shard-7"));
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {}); // keep the output quiet

    const result = await callTool("create_note", { title: "x", body: "y" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("nothing was saved");
    expect(result.content[0]?.text).not.toContain("shard-7"); // the details go to the logs, not the model
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("shard-7"));
  });

  it("doesn't blame the cursor alone when the store fails during a paged list", async () => {
    vi.spyOn(env.NOTES, "list").mockRejectedValue(new Error("KV outage at shard-3"));
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await callTool("list_notes", { cursor: "some-cursor" });
    expect(result.isError).toBe(true);
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("may be out of date or invalid"); // it might be the cursor...
    expect(text).toContain("briefly unavailable"); // ...or the store
    expect(text).not.toContain("shard-3");
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("shard-3")); // logged, not hidden
  });

  it("doesn't claim a delete happened when the store fails mid-delete", async () => {
    const note = await create({ title: "Keep me?", body: "z" });
    vi.spyOn(env.NOTES, "delete").mockRejectedValue(new Error("KV timeout"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await callTool("delete_note", { id: note.id });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("may not have been deleted");
  });

  it("answers 20 concurrent create_note calls, each with its own note", async () => {
    const titles = Array.from({ length: 20 }, (_, i) => `Note ${i + 1}`);
    const notes = await Promise.all(titles.map((title) => create({ title, body: `Body of ${title}` })));

    notes.forEach((note, i) => {
      expect(note.title).toBe(titles[i]);
      expect(note.body).toBe(`Body of ${titles[i]}`);
    });
    expect(new Set(notes.map((note) => note.id)).size).toBe(20);
  });
});
