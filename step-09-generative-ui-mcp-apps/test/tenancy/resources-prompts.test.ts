import { beforeAll, describe, expect, it } from "vitest";
import { accessToken } from "../auth.js";
import { directions, expectNoSecrets, send, setUpCompanies, type Company } from "./fixtures.js";

// Resources and prompts. This server registers none yet (TENANCY.md, section 3): its
// notes were in steps 2 to 4, and skills come in step 10. So the checks are:
// - the lists are empty, and if a resource or prompt is ever added, the first tests fail
//   until it is added to this suite;
// - guessed URIs (notes, orders, settings, KV keys, widgets) and guessed prompt names that
//   point at the other company are refused and leak nothing;
// - a token for the other company can't even ask.

let companies: { a: Company; b: Company };

beforeAll(async () => {
  companies = await setUpCompanies();
});

// A JSON-RPC answer is either a result or an error.
function parse(text: string): { result?: Record<string, unknown>; error?: { code: number; message: string } } {
  return JSON.parse(text) as { result?: Record<string, unknown>; error?: { code: number; message: string } };
}

// An empty list, or "method not found" because the server offers no such feature at all.
function expectNothingListed(text: string, key: string): void {
  const body = parse(text);
  if (body.error) {
    expect(body.error.code).toBe(-32601);
  } else {
    expect(body.result?.[key]).toEqual([]);
  }
}

function guessedUris(target: Company): string[] {
  const org = target.admin.orgId;
  const user = target.admin.userId;
  const order = target.secret.orderNo;
  return [
    `note://${user}/1`,
    `notes://${org}/${user}/welcome`,
    `stockroom://orgs/${org}/orders/${order}`,
    `stockroom://orders/${order}`,
    `stockroom://orders/1`,
    `stockroom://orgs/${org}/settings`,
    `kv://org:${org}:settings`,
    `org:${org}:settings`,
    `ui://stockroom/orders?org=${org}`,
    `file:///etc/passwd`,
  ];
}

describe("cross-tenant: resources and prompts", () => {
  for (const [name, pair] of directions(() => companies)) {
    describe(name, () => {
      it("lists no resources, resource templates or prompts (add any new one to this suite)", async () => {
        const { attacker } = pair();
        expectNothingListed((await send("resources/list", {}, attacker.admin.token)).text, "resources");
        expectNothingListed((await send("resources/templates/list", {}, attacker.admin.token)).text, "resourceTemplates");
        expectNothingListed((await send("prompts/list", {}, attacker.admin.token)).text, "prompts");
      });

      it("refuses every guessed resource URI that points at the other company", async () => {
        const { attacker, target } = pair();
        for (const role of ["admin", "member"] as const) {
          for (const uri of guessedUris(target)) {
            const { text } = await send("resources/read", { uri }, attacker[role].token);
            const body = parse(text);
            expect(body.error, uri).toBeDefined();
            expect(body.result, uri).toBeUndefined();
            expectNoSecrets(text, target, uri, uri);
          }
        }
      });

      it("refuses every guessed prompt name, with or without the other company's ID", async () => {
        const { attacker, target } = pair();
        const names = ["sales_report", "company_notes", `notes_${target.admin.orgId}`, "orders"];
        for (const promptName of names) {
          const args = { orgId: target.admin.orgId, order: target.secret.orderNo };
          const { text } = await send("prompts/get", { name: promptName, arguments: args }, attacker.admin.token);
          const body = parse(text);
          expect(body.error, promptName).toBeDefined();
          expectNoSecrets(text, target, JSON.stringify({ promptName, args }), promptName);
        }
      });

      it("refuses resources and prompts with a token for the other company (403 before any handler runs)", async () => {
        const { attacker, target } = pair();
        const forged = await accessToken({ sub: attacker.admin.userId, org_id: target.admin.orgId });
        for (const [method, params] of [
          ["resources/list", {}],
          ["resources/templates/list", {}],
          ["resources/read", { uri: guessedUris(target)[0]! }],
          ["prompts/list", {}],
          ["prompts/get", { name: "sales_report" }],
        ] as const) {
          const { status, text } = await send(method, params, forged);
          expect(status, method).toBe(403);
          expectNoSecrets(text, target, JSON.stringify(params), method);
        }
      });
    });
  }
});
