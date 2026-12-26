import { exports } from "cloudflare:workers";
import { SKILL_BASE_URI } from "../src/skills/source.js";
import { mcpRequest } from "./mcp.js";

// Helpers for the skills tests: the three requests a client makes (skills/list, skills/get,
// resources/read), sent to the Worker exactly as a client would, with a given token.

export const SHARED_SKILL_URI = `${SKILL_BASE_URI}monthly-sales-review/SKILL.md`;
export const PLAYBOOK_SKILL_URI = `${SKILL_BASE_URI}company-playbook/SKILL.md`;

export interface SkillEntry {
  uri: string;
  frontmatter: { name: string; description: string; [key: string]: unknown };
  resources: { uri: string; digest: string; size: number }[] | "dynamic";
}

export interface RpcAnswer {
  status: number;
  text: string;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

export async function send(method: string, params: Record<string, unknown>, token: string): Promise<RpcAnswer> {
  const response = await exports.default.fetch(mcpRequest(method, params, token));
  const text = await response.text();
  let body: { result?: Record<string, unknown>; error?: { code: number; message: string } } = {};
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    // Not JSON (for example a 403 page): status and text are enough for the tests.
  }
  return { status: response.status, text, result: body.result, error: body.error };
}

export async function listSkills(token: string): Promise<{ answer: RpcAnswer; skills: SkillEntry[] }> {
  const answer = await send("skills/list", {}, token);
  return { answer, skills: (answer.result?.skills ?? []) as SkillEntry[] };
}

export async function getSkill(uri: string, token: string): Promise<{ answer: RpcAnswer; skill?: SkillEntry }> {
  const answer = await send("skills/get", { uri }, token);
  return { answer, skill: answer.result?.skill as SkillEntry | undefined };
}

// One file's text through resources/read, or undefined when the server refused.
export async function readSkillFile(uri: string, token: string): Promise<{ answer: RpcAnswer; text?: string }> {
  const answer = await send("resources/read", { uri }, token);
  const contents = answer.result?.contents as { text?: string }[] | undefined;
  return { answer, text: contents?.[0]?.text };
}

// The digest format the extension uses: sha256: and 64 lowercase hex characters, over the
// file's raw bytes.
export async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return `sha256:${[...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

// The lines of a Markdown text that sit inside a fenced code block, by CommonMark's rule:
// a fence of three or more backticks opens a block, and only a line of at least as many
// backticks (and nothing else) closes it. Text inside is shown as-is, never as Markdown.
export function linesInsideFences(markdown: string): Set<number> {
  const inside = new Set<number>();
  let open: number | null = null;
  markdown.split("\n").forEach((line, index) => {
    if (open === null) {
      const opening = /^(`{3,})/.exec(line);
      if (opening) open = opening[1]!.length;
      return;
    }
    const closing = /^(`{3,})\s*$/.exec(line);
    if (closing && closing[1]!.length >= open) {
      open = null;
      return;
    }
    inside.add(index);
  });
  return inside;
}
