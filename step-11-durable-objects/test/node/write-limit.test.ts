import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Architecture check: every tool that writes asks the rate limit first (src/tools/write-limit.ts).
// A new write tool that forgets it fails here.

const DIR = fileURLToPath(new URL("../../src/tools", import.meta.url).href);

function problem(source: string): string | null {
  const code = source.replaceAll("\r\n", "\n");
  const tool = /register(?:App)?Tool\(\s*(?:server,\s*)?"(\w+)"/.exec(code)?.[1];
  if (!tool) return null; // a helper, not a tool
  // Anything not marked read-only counts as a write, so a missing annotation can't hide one.
  const writes = !/readOnlyHint: true/.test(code);
  const checksFirst = new RegExp(
    `\\n    async \\([^\\n]*\\) => \\{\\n      const limited = await writeLimit\\(caller, "${tool}"\\);\\n      if \\(limited\\) return limited;\\n`,
  ).test(code);
  if (writes && !checksFirst) return `${tool} writes, but doesn't call writeLimit(caller, "${tool}") first`;
  if (!writes && code.includes("writeLimit(")) return `${tool} only reads, so it shouldn't use up the write limit`;
  return null;
}

describe("the write limit comes first in every write tool", () => {
  // Every tool file, without the helper itself, whose comment shows how to call it.
  const sources = readdirSync(DIR)
    .filter((file) => file.endsWith(".ts") && file !== "write-limit.ts")
    .map((file) => readFileSync(`${DIR}/${file}`, "utf8"));

  it("holds for every tool", () => {
    expect(sources.filter((source) => source.includes("await writeLimit(caller"))).toHaveLength(9);
    expect(sources.map(problem).filter((found) => found !== null)).toEqual([]);
  });

  it("would catch a write tool without it, or with it too late", () => {
    const limited = sources.find((source) => source.includes('writeLimit(caller, "create_order")'))!.replaceAll("\r\n", "\n");
    const check = '      const limited = await writeLimit(caller, "create_order");\n      if (limited) return limited;\n';
    expect(limited).toContain(check);
    expect(problem(limited)).toBeNull();
    expect(problem(limited.replace(check, ""))).toContain("create_order writes");
    expect(problem(limited.replace(check, `      await createOrder();\n${check}`))).toContain("create_order writes");
  });
});
