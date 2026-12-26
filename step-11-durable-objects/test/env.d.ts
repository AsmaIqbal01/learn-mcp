import type { D1Migration } from "cloudflare:test";

// The binding vitest.config.ts adds for the tests only; the Worker never sees it.
declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      // policies/<set>/<file>.md, as text (vitest.config.ts).
      TEST_POLICIES: Record<string, Record<string, string>>;
    }
  }
}
