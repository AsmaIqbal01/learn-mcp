import { userState, WRITE_LIMIT } from "../state/user-state.js";
import type { TenantContext } from "../tenant/context.js";
import { storeFailure, toolError } from "./tool-error.js";

// The first thing every write tool does, before the role check or any work:
//   const limited = await writeLimit(caller, "create_order");
//   if (limited) return limited;
// Returns null when the call may go ahead. test/node/write-limit.test.ts fails if a write tool
// leaves it out. If the count can't be read, the write is refused: a limit that switches itself
// off when something breaks isn't a limit.
export async function writeLimit(caller: TenantContext, tool: string) {
  let result;
  try {
    result = await userState(caller).takeWrite();
  } catch (error) {
    return storeFailure(tool, error, "This change couldn't be started just now, and nothing was changed. Try again in a moment.");
  }
  if (result.allowed) return null;
  return toolError(
    `Rate limit reached: each user can make at most ${WRITE_LIMIT} changes a minute. Nothing was changed by this call. ` +
      `Wait ${result.retryAfterSeconds} seconds, then call ${tool} again with the same arguments. ` +
      "Tools that only read still work in the meantime.",
  );
}
