import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { addMemberTo, signUpTestUser, type TestUser } from "./auth.js";
import { callTool, resetNotes, rpc, useToken } from "./mcp.js";

// Each user sees and changes only their own notes, even inside the same company, and
// only admins can list a company's members.

beforeEach(resetNotes);

async function as<T>(user: TestUser, work: () => Promise<T>): Promise<T> {
  useToken(user.token);
  return work();
}

async function createNoteAs(user: TestUser, title: string): Promise<string> {
  const result = await as(user, () => callTool("create_note", { title, body: `${title}, private to its author.` }));
  expect(result.isError).toBeFalsy();
  return (result.structuredContent as { id: string }).id;
}

describe("notes are private to their author", () => {
  let alice: TestUser;
  let bob: TestUser; // a different company
  let carol: TestUser; // Alice's company, a different user
  let aliceNote: string;

  beforeEach(async () => {
    alice = await signUpTestUser("Alice");
    bob = await signUpTestUser("Bob");
    carol = await addMemberTo(alice, "Carol");
    aliceNote = await createNoteAs(alice, "Alice's pricing call");
  });

  it("stores the note under the author's company and user", async () => {
    const { keys } = await env.NOTES.list({ prefix: `org:${alice.orgId}:user:${alice.userId}:note:` });
    expect(keys.map((key) => key.name)).toEqual([`org:${alice.orgId}:user:${alice.userId}:note:${aliceNote}`]);
  });

  for (const [who, other] of [
    ["a user in another company", () => bob],
    ["another user in the same company", () => carol],
  ] as const) {
    describe(who, () => {
      it("can't read the note, even with its ID", async () => {
        const result = await as(other(), () => callTool("get_note", { id: aliceNote }));
        expect(result.isError).toBe(true);
        expect(result.content[0]!.text).toContain("No note has the ID");
        expect(JSON.stringify(result)).not.toContain("pricing call");
      });

      it("doesn't see it in list_notes", async () => {
        const result = await as(other(), () => callTool("list_notes", {}));
        expect((result.structuredContent as { notes: unknown[] }).notes).toEqual([]);
      });

      it("can't read it as a note:// resource", async () => {
        const body = await as(other(), () => rpc("resources/read", { uri: `note://${aliceNote}` }));
        expect(body.error).toBeDefined();
        expect(JSON.stringify(body)).not.toContain("pricing call");
      });

      it("can't delete it, and it is still there for Alice", async () => {
        const result = await as(other(), () => callTool("delete_note", { id: aliceNote }));
        expect(result.isError).toBe(true);
        const stillThere = await as(alice, () => callTool("get_note", { id: aliceNote }));
        expect(stillThere.isError).toBeFalsy();
      });
    });
  }

  it("ignores a company or user ID smuggled into a tool argument", async () => {
    const result = await as(bob, () =>
      callTool("get_note", { id: aliceNote, orgId: alice.orgId, userId: alice.userId }),
    );
    // Unknown arguments are refused by the strict input schema; they are never used.
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain("pricing call");
  });
});

describe("list_company_members", () => {
  let admin: TestUser;
  let member: TestUser;

  beforeEach(async () => {
    admin = await signUpTestUser("Admin Ayesha");
    member = await addMemberTo(admin, "Member Moiz");
  });

  it("refuses a member with a clear 403-style error", async () => {
    const result = await as(member, () => callTool("list_company_members", {}));
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Forbidden (403)");
    expect(result.content[0]!.text).toContain("only company admins");
    expect(result.structuredContent).toBeUndefined();
  });

  it("lists the company's members, with their roles, for an admin", async () => {
    const result = await as(admin, () => callTool("list_company_members", {}));
    expect(result.isError).toBeFalsy();
    const { members, nextCursor } = result.structuredContent as {
      members: { userId: string; role: string }[];
      nextCursor: string | null;
    };
    expect(members.map(({ userId, role }) => ({ userId, role }))).toEqual([
      { userId: admin.userId, role: "admin" },
      { userId: member.userId, role: "member" },
    ]);
    expect(nextCursor).toBeNull();
  });

  it("never shows people from another company", async () => {
    const outsider = await signUpTestUser("Outsider");
    const result = await as(admin, () => callTool("list_company_members", {}));
    expect(JSON.stringify(result)).not.toContain(outsider.userId);
  });
});
