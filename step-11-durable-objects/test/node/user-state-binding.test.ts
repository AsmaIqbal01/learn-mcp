import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Architecture check: only src/state/user-state.ts may reach the UserState Durable Object.
//
// The object's name is its whole access check, and userState(caller) is the one place that
// builds it from the verified token. Code that used the binding directly could name any
// object, so any mention of it elsewhere in src/ fails here, comments included.

const SRC = fileURLToPath(new URL("../../src", import.meta.url).href);
const ALLOWED = "state/user-state.ts";

// The binding under any spelling (env.USER_STATE, env["USER_STATE"], const { USER_STATE } = env),
// and the class reached through ctx.exports or cloudflare:workers' exports, which needs no binding.
const REACHES_OBJECT = /USER_STATE|\bexports\s*(\.\s*|\[\s*["'`])UserState\b/;

function offenders(files: Record<string, string>): string[] {
  return Object.keys(files).filter((file) => file !== ALLOWED && REACHES_OBJECT.test(files[file]!));
}

function sourceFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of readdirSync(SRC, { recursive: true, withFileTypes: true })) {
    // The generated file is the widgets' bundled HTML, not code that runs in the Worker.
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name) || entry.name === "html.generated.ts") continue;
    const path = join(entry.parentPath, entry.name);
    files[relative(SRC, path).replaceAll("\\", "/")] = readFileSync(path, "utf8");
  }
  return files;
}

describe("only src/state/user-state.ts reaches the UserState object", () => {
  it("finds no other file in src/ that uses it", () => {
    const files = sourceFiles();
    // The allowed file does use it, so an empty answer can't come from reading the wrong folder.
    expect(files[ALLOWED]).toMatch(REACHES_OBJECT);
    expect(offenders(files), "use userState(caller) from src/state/user-state.ts instead").toEqual([]);
  });

  it("would catch each way around the helper", () => {
    const planted = {
      "tools/a.ts": "env.USER_STATE.getByName(args.name)",
      "tools/b.ts": 'env["USER_STATE"]',
      "tools/c.ts": "const { USER_STATE } = env;",
      "tools/d.ts": "ctx.exports.UserState.getByName(name)",
      "tools/fine.ts": 'import { userState } from "../state/user-state.js"; userState(caller).getDraft();',
      "index.ts": 'export { UserState } from "./state/user-state.js";',
    };
    expect(offenders(planted)).toEqual(["tools/a.ts", "tools/b.ts", "tools/c.ts", "tools/d.ts"]);
  });
});
