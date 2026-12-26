import type { McpServer } from "@modelcontextprotocol/server";
import { type Skill, type SkillReadResult, type SkillSource, SkillsExtension, skillEntry } from "@modelcontextprotocol/server/ext/skills";
import type { TenantContext } from "../tenant/context.js";
import { getPlaybook, PLAYBOOK_SKILL_NAME, renderPlaybook } from "./playbook.js";
import { SHARED_SKILLS } from "./shared.js";

// Every skill URI this server serves starts with this: skill://stockroom/<name>/SKILL.md.
export const SKILL_BASE_URI = "skill://stockroom/";

// One skill as this server holds it: the entry clients see in skills/list and skills/get
// (URI, frontmatter, and every file with its digest and size), and the files' text by URI,
// for resources/read.
interface ServedSkill {
  entry: Skill;
  files: Map<string, string>;
}

// skillEntry builds the manifest the extension requires: it parses the frontmatter, checks
// the name matches the folder, and computes each file's SHA-256 digest and size from the
// exact bytes we serve. A client binds the user's approval to those digests, so changing a
// file changes its digest and the client asks for approval again.
async function serve(name: string, files: Record<string, string>): Promise<ServedSkill> {
  const entry = await skillEntry(name, files, { baseUri: SKILL_BASE_URI });
  const base = `${SKILL_BASE_URI}${name}/`;
  return { entry, files: new Map(Object.entries(files).map(([path, text]) => [base + path, text])) };
}

// The shared skills are the same for every caller and come only from files bundled into the
// Worker, so their entries are built once per Worker instance and reused. This keeps no
// request's or company's data between requests: only the bundled text and its digests.
let shared: Promise<ServedSkill[]> | undefined;
function sharedSkills(): Promise<ServedSkill[]> {
  shared ??= Promise.all(Object.entries(SHARED_SKILLS).map(([name, files]) => serve(name, files)));
  return shared;
}

// The skills one caller may see. This is the decision the extension leaves to us: it
// answers skills/list, skills/get and resources/read only with what this returns, so a skill
// that isn't here can't be listed, fetched or read.
//
// - The shared skills, the same for everyone.
// - The caller's own company-playbook, built from the caller's company's row, read with the
//   tenant context from the verified token. Its URI is the same for every company
//   (skill://stockroom/company-playbook/SKILL.md) and carries no company ID, so there is
//   nothing in it to change: whoever asks for it gets their own company's.
//
// The playbook is read only when a skills method asks for it, not on every request, and
// fresh each time, so its digest always matches what Neon holds now.
async function skillsFor(caller: TenantContext): Promise<ServedSkill[]> {
  const playbook = await serve(PLAYBOOK_SKILL_NAME, { "SKILL.md": renderPlaybook(await getPlaybook(caller)) });
  return [...(await sharedSkills()), playbook];
}

// The SkillSource the extension calls. Each method receives the SDK's request context too,
// but we use the caller resolved from the verified token, exactly as the tools do.
export function createSkillSource(caller: TenantContext): SkillSource {
  return {
    async list() {
      // A short catalog, so one page with no cursor.
      return { skills: (await skillsFor(caller)).map((skill) => skill.entry) };
    },
    async get(uri) {
      // Undefined tells the extension "not served", which it answers with -32602, the error
      // the spec requires for a URI that isn't one of this caller's skills.
      return (await skillsFor(caller)).find((skill) => skill.entry.uri === uri)?.entry;
    },
    async read(uri): Promise<SkillReadResult | undefined> {
      for (const skill of await skillsFor(caller)) {
        const text = skill.files.get(uri);
        if (text !== undefined) return { text, mimeType: "text/markdown" };
      }
      return undefined;
    },
    // No listResources: skill files stay out of resources/list (clients find them through
    // skills/list), so the resource list stays the widgets only.
  };
}

// Serves the caller's skills on this request's server. It registers skills/list,
// skills/get and the skill:// resource template, and declares the extension in the
// server's capabilities. It must run before the server connects, so createServer calls it.
//
// cacheScope "private": the list depends on who is asking (it includes the caller's
// company playbook), so no shared cache may hand it to another caller. ttlMs 0:
// clients ask again rather than reuse an old answer, so an updated playbook shows at once.
export function attachSkills(server: McpServer, caller: TenantContext): void {
  new SkillsExtension({
    source: createSkillSource(caller),
    baseUri: SKILL_BASE_URI,
    cacheHint: { ttlMs: 0, cacheScope: "private" },
  }).attach(server);
}
