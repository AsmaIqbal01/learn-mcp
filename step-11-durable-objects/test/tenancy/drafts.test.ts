import { beforeAll, describe, expect, it } from "vitest";
import { createOrder } from "../../src/sales/create-order.js";
import { directions, send, setUpCompanies, snapshot, type Company } from "./fixtures.js";

// Draft orders across companies (step 11), on both tiers: nobody sees another person's draft,
// a draft naming another company's customer or product goes nowhere, and a submission ID finds
// only its own company's order.

let companies: { a: Company; b: Company };

beforeAll(async () => {
  companies = await setUpCompanies();
});

const call = async (name: string, args: Record<string, unknown>, token: string) =>
  JSON.parse((await send("tools/call", { name, arguments: args }, token)).text).result as {
    isError?: boolean;
    content: { text: string }[];
    structuredContent?: Record<string, unknown>;
  };

const databaseOf = (company: Company) => ({
  orgId: company.admin.orgId,
  database: company.tier === "shared" ? ("HYPERDRIVE" as const) : ("HYPERDRIVE_ENTERPRISE" as const),
});

describe("cross-tenant: draft orders", () => {
  for (const [name, pair] of directions(() => companies)) {
    describe(name, () => {
      it("shows the target's draft to nobody else, in either company", async () => {
        const { attacker, target } = pair();
        const { email, product } = target.secret;
        await call("add_to_draft", { customerEmail: email, items: [{ product, quantity: 7 }] }, target.member.token);

        for (const token of [attacker.admin.token, attacker.member.token, target.admin.token]) {
          expect((await call("view_draft", {}, token)).structuredContent).toEqual({ draft: null });
          await call("clear_draft", {}, token);
          expect((await call("submit_draft", {}, token)).isError).toBe(true);
        }
        // Still there, untouched, for the person who wrote it.
        expect((await call("view_draft", {}, target.member.token)).structuredContent).toMatchObject({
          draft: { customerEmail: email, items: [{ product, quantity: 7 }] },
        });
        await call("clear_draft", {}, target.member.token);
      });

      it("creates no order for the other company's customer or product", async () => {
        const { attacker, target } = pair();
        const before = [await snapshot(attacker), await snapshot(target)];
        for (const draft of [
          { customerEmail: target.secret.email, items: [{ product: "Dish Soap 1L", quantity: 1 }] },
          { customerEmail: "stock@bluebellpharmacy.example", items: [{ product: target.secret.product, quantity: 1 }] },
        ]) {
          await call("add_to_draft", draft, attacker.member.token);
          const refused = await call("submit_draft", {}, attacker.member.token);
          expect(refused.isError).toBe(true);
          expect(refused.content[0]!.text).toContain("was found");
          await call("clear_draft", {}, attacker.member.token);
        }
        expect([await snapshot(attacker), await snapshot(target)]).toEqual(before);
      });

      it("never returns the other company's order for the same submission ID", async () => {
        const { attacker, target } = pair();
        const submissionId = crypto.randomUUID();
        const theirs = await createOrder(databaseOf(target), {
          customerEmail: target.secret.email,
          orderDate: "2026-12-01",
          items: [{ product: target.secret.product, quantity: 1 }],
          submissionId,
        });
        expect(theirs).toMatchObject({ ok: true, alreadySaved: false });
        const ours = await createOrder(databaseOf(attacker), {
          customerEmail: attacker.secret.email,
          orderDate: "2026-12-01",
          items: [{ product: attacker.secret.product, quantity: 1 }],
          submissionId,
        });
        expect(ours).toMatchObject({ ok: true, alreadySaved: false, order: { customer: attacker.secret.customer } });
      });
    });
  }
});
