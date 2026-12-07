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
export function storeFailure(tool: string, error: unknown, message: string) {
  console.error(JSON.stringify({ event: "store_failure", tool, error: String(error) }));
  return toolError(message);
}
