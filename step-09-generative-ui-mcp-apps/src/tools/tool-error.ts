// A recoverable tool error: isError tells the model the call failed, and the text
// says what went wrong and what to do next, so it can fix the call instead of giving up.
export function toolError(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

// For failures the model can't fix by changing its input, such as a data store (KV or
// the Neon database) being unreachable.
// If a tool threw instead, the SDK would send the raw error message to the model: no next
// step, and internal details it doesn't need. So the details go to the Workers logs for
// you, and the model gets a plain message saying what happened and what to try.
//
// The log gets the kind of failure, never its message: a Postgres message can quote a
// row's values ("Key (email)=(orders@bluebell.example) already exists"), and a log is
// read by people who may not be allowed to see that company's data (book lesson 19.10).
// The error's name, Postgres's SQLSTATE code and the constraint's name are enough to
// find the cause.
export function storeFailure(tool: string, error: unknown, message: string) {
  const details = (error ?? {}) as { name?: unknown; code?: unknown; constraint?: unknown };
  console.error(
    JSON.stringify({
      event: "store_failure",
      tool,
      name: typeof details.name === "string" ? details.name : "unknown",
      code: typeof details.code === "string" ? details.code : undefined,
      constraint: typeof details.constraint === "string" ? details.constraint : undefined,
    }),
  );
  return toolError(message);
}

// The 403-style answer every admin-only tool gives a member. The role is read from the
// membership table on this request (src/tenant/context.ts), so a demoted admin gets it on
// their very next call. Returns null for an admin, so a tool can write:
//   const refused = adminOnly(caller, "change the company's settings"); if (refused) return refused;
export function adminOnly(caller: { role: string }, action: string) {
  if (caller.role === "admin") return null;
  return toolError(
    `Forbidden (403): only company admins can ${action}, and your role in this company is "${caller.role}". ` +
      "Ask a company admin to do it. Don't retry this tool.",
  );
}
