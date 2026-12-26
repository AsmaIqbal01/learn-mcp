import { beforeAll, describe, expect, it } from "vitest";
import { accessToken } from "../auth.js";
import { getSkill, listSkills, PLAYBOOK_SKILL_URI, readSkillFile, send, SHARED_SKILL_URI } from "../skills.js";
import { asOwnerIn, directions, expectNoSecrets, secretValues, setUpCompanies, type Company } from "./fixtures.js";

// Skills over MCP across companies (step 10, TENANCY.md). Company A on the shared tier and
// company B on the dedicated tier each have a playbook with a secret target in it
// (fixtures.ts). In both directions, as an admin and as a member:
// - skills/list, skills/get and resources/read give the caller its own playbook and never
//   any of the other company's;
// - guessed skill URIs that name the other company give nothing of it;
// - a token for the other company is refused before any handler runs;
// - the shared skill is byte for byte the same for both, and holds no company's data.

let companies: { a: Company; b: Company };

beforeAll(async () => {
  companies = await setUpCompanies();
});

function guessedSkillUris(target: Company): string[] {
  const org = target.admin.orgId;
  return [
    `${PLAYBOOK_SKILL_URI}?org=${org}`,
    `${PLAYBOOK_SKILL_URI}#${org}`,
    `skill://stockroom/${org}/company-playbook/SKILL.md`,
    `skill://stockroom/company-playbook-${org}/SKILL.md`,
    `skill://stockroom/company-playbook/${org}/SKILL.md`,
    `skill://${org}/company-playbook/SKILL.md`,
    `skill://stockroom/../company-playbook/SKILL.md`,
    `skill://stockroom/company-playbook/SKILL.md/../../${org}`,
  ];
}

describe("cross-tenant: skills", () => {
  for (const [name, pair] of directions(() => companies)) {
    describe(name, () => {
      for (const role of ["admin", "member"] as const) {
        it(`skills/list, as ${role}, lists the caller's own playbook and nothing of the other's`, async () => {
          const { attacker, target } = pair();
          const { answer, skills } = await listSkills(attacker[role].token);
          expect(answer.result).toMatchObject({ cacheScope: "private" });
          expect(skills.map((skill) => skill.uri).sort()).toEqual([PLAYBOOK_SKILL_URI, SHARED_SKILL_URI].sort());
          expectNoSecrets(answer.text, target, "", "skills/list");
        });

        it(`skills/get and resources/read, as ${role}, serve the caller's own playbook`, async () => {
          const { attacker, target } = pair();
          const got = await getSkill(PLAYBOOK_SKILL_URI, attacker[role].token);
          expectNoSecrets(got.answer.text, target, "", "skills/get");

          const { answer, text } = await readSkillFile(PLAYBOOK_SKILL_URI, attacker[role].token);
          expect(text).toContain(attacker.secret.playbookTarget);
          expect(text).not.toContain(target.secret.playbookTarget);
          expectNoSecrets(answer.text, target, "", "resources/read");
        });

        it(`guessed skill URIs that name the other company, as ${role}, give nothing of it`, async () => {
          const { attacker, target } = pair();
          for (const uri of guessedSkillUris(target)) {
            for (const method of ["skills/get", "resources/read"] as const) {
              const { text, result } = await send(method, { uri }, attacker[role].token);
              // Refused, or at most the caller's own playbook: the URI carries no company,
              // so there is nothing in it that could select another one.
              if (result !== undefined) expect(text, `${method} ${uri}`).not.toContain(target.secret.playbookTarget);
              expectNoSecrets(text, target, uri, `${method} ${uri}`);
            }
          }
        });
      }

      it("refuses skills with a token for the other company (403 before any handler runs)", async () => {
        const { attacker, target } = pair();
        const forged = await accessToken({ sub: attacker.admin.userId, org_id: target.admin.orgId });
        for (const [method, params] of [
          ["skills/list", {}],
          ["skills/get", { uri: PLAYBOOK_SKILL_URI }],
          ["resources/read", { uri: PLAYBOOK_SKILL_URI }],
        ] as const) {
          const { status, text } = await send(method, params, forged);
          expect(status, method).toBe(403);
          expectNoSecrets(text, target, JSON.stringify(params), method);
        }
      });
    });
  }

  it("serves the shared skill byte for byte the same to both companies, with no company's data in it", async () => {
    const { a, b } = companies;
    const fromA = await readSkillFile(SHARED_SKILL_URI, a.member.token);
    const fromB = await readSkillFile(SHARED_SKILL_URI, b.member.token);
    expect(fromA.text).toBeDefined();
    expect(fromA.text).toBe(fromB.text);
    const shared = fromA.text!;

    // Neither company's secrets, IDs or people.
    for (const company of [a, b]) {
      for (const value of secretValues(company.secret)) expect(shared, value).not.toContain(value);
      for (const id of [company.admin.orgId, company.admin.userId, company.member.userId]) expect(shared, id).not.toContain(id);
    }
    // Nor anything from the seeded data both companies share: customer, city and product
    // names, the settings' currencies, and the playbook text, read from each company's own
    // database. The skill tells the model which tools to call; the data comes from them.
    for (const company of [a, b]) {
      const words = await asOwnerIn(company, async (db) => {
        const values = async (sql: string) =>
          (await db.query<{ v: string }>(sql, [company.admin.orgId])).rows.map((row) => row.v).filter((v) => v.length > 3);
        return [
          ...(await values("select name as v from customers where org_id = $1")),
          ...(await values("select email as v from customers where org_id = $1")),
          ...(await values("select city as v from customers where org_id = $1")),
          ...(await values("select name as v from products where org_id = $1")),
          ...(await values("select unnest(sales_targets) as v from company_playbooks where org_id = $1")),
          ...(await values("select product_terms as v from company_playbooks where org_id = $1")),
          ...(await values("select unnest(sign_off_steps) as v from company_playbooks where org_id = $1")),
        ];
      });
      expect(words.length, `${company.label} has seeded data to compare with`).toBeGreaterThan(10);
      for (const word of words) expect(shared, `${company.label}: ${word}`).not.toContain(word);
    }
  });
});
