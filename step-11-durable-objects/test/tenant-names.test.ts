import { describe, expect, it } from "vitest";
import type { TenantContext } from "../src/tenant/context.js";
import { TenantEnvelope, tenantEnvelope, tenantKey, tenantObjectName } from "../src/tenant/names.js";

// Unit tests for the names built from the tenant context. No database, no requests.

const ctx: TenantContext = {
  orgId: "orgA1",
  userId: "userX9",
  role: "member",
  tier: "shared",
  database: "HYPERDRIVE",
  requestId: "6f1c1f5e-8d0a-4a0e-9a59-1c2b3d4e5f60",
};
const otherCompany: TenantContext = { ...ctx, orgId: "orgB2" };

describe("tenantKey", () => {
  it("starts every key with the company", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:orgA1:settings");
    expect(tenantKey(ctx, "cache", "orders", "page-2")).toBe("org:orgA1:cache:orders:page-2");
  });

  it("gives two companies different keys for the same parts", () => {
    expect(tenantKey(ctx, "settings")).not.toBe(tenantKey(otherCompany, "settings"));
  });

  it("refuses a part that could forge a separator and read as another company's key", () => {
    // Without this check, parts "x:org:orgB2" would build "org:orgA1:x:org:orgB2".
    expect(() => tenantKey(ctx, "x:org:orgB2")).toThrow(/can't be part of a key/);
    expect(() => tenantKey(ctx, "a b")).toThrow();
    expect(() => tenantKey(ctx, "")).toThrow();
    expect(() => tenantKey(ctx, "x".repeat(129))).toThrow();
  });

  it("needs at least one part, so the bare company prefix is never a key", () => {
    expect(() => tenantKey(ctx)).toThrow(/at least one part/);
  });

  it("refuses a context whose company ID isn't in the expected shape", () => {
    expect(() => tenantKey({ orgId: "orgA1:settings" }, "x")).toThrow();
    expect(() => tenantKey({ orgId: "" }, "x")).toThrow();
  });
});

describe("tenantObjectName", () => {
  it("names one object per person per company", () => {
    expect(tenantObjectName(ctx)).toBe("org:orgA1:user:userX9");
  });

  it("gives the same person different objects in different companies", () => {
    expect(tenantObjectName(ctx)).not.toBe(tenantObjectName(otherCompany));
  });

  it("refuses IDs that could forge a separator", () => {
    expect(() => tenantObjectName({ orgId: "orgA1", userId: "u:org:orgB2" })).toThrow();
    expect(() => tenantObjectName({ orgId: "orgA1:user:x", userId: "u" })).toThrow();
  });
});

describe("TenantEnvelope", () => {
  it("carries the company, the user and the request, and nothing else", () => {
    expect(tenantEnvelope(ctx)).toEqual({ orgId: "orgA1", userId: "userX9", requestId: ctx.requestId });
  });

  it("leaves out the role and tier, which the handler must read fresh when the work runs", () => {
    const envelope = tenantEnvelope(ctx) as Record<string, unknown>;
    expect(envelope).not.toHaveProperty("role");
    expect(envelope).not.toHaveProperty("tier");
  });

  it("parses a valid envelope from a message, and refuses a broken one", () => {
    expect(TenantEnvelope.parse({ orgId: "orgA1", userId: "userX9", requestId: ctx.requestId })).toEqual(
      tenantEnvelope(ctx),
    );
    expect(TenantEnvelope.safeParse({ orgId: "orgA1", userId: "userX9" }).success).toBe(false);
    expect(TenantEnvelope.safeParse({ ...tenantEnvelope(ctx), orgId: "a:b" }).success).toBe(false);
    expect(TenantEnvelope.safeParse({ ...tenantEnvelope(ctx), requestId: "not-a-uuid" }).success).toBe(false);
  });
});
