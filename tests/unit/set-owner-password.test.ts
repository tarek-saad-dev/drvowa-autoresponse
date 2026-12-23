import { describe, expect, it, vi } from "vitest";
import { setWorkspaceOwnerPassword } from "@/modules/platform-admin/set-owner-password";
import { verifyPassword } from "@/modules/auth/password";

const BIZ = "11111111-1111-1111-1111-111111111111";
const OWNER = "22222222-2222-2222-2222-222222222222";
const ADMIN = "33333333-3333-3333-3333-333333333333";

function harness() {
  const statements: { text: string; inputs: { name: string; value: unknown }[] }[] = [];
  const audit = vi.fn(async () => ({}));
  const deps = {
    findOwner: async () => ({ userId: OWNER, email: "owner@example.com" }),
    // real signup hash mechanism
    runTransaction: async (fn: never) => (fn as (trx: unknown) => Promise<unknown>)({
      execute: async (text: string, inputs: { name: string; value: unknown }[]) => {
        statements.push({ text, inputs });
        return text.includes("TblSession") ? 3 : 1;
      },
      query: async () => ({ recordset: [] }),
    }),
    audit: audit as never,
  };
  return { statements, audit, deps };
}

const base = { businessId: BIZ, actorUserId: ADMIN, reason: "owner locked out" };

describe("setWorkspaceOwnerPassword", () => {
  it("rejects weak and mismatched passwords before any write", async () => {
    const { statements, deps } = harness();
    await expect(setWorkspaceOwnerPassword(
      { ...base, password: "short", confirmPassword: "short" }, deps as never)).rejects.toThrow();
    await expect(setWorkspaceOwnerPassword(
      { ...base, password: "long-enough-1", confirmPassword: "long-enough-2" }, deps as never)).rejects.toThrow();
    expect(statements).toHaveLength(0);
  });

  it("stores a bcrypt hash verifiable by the login mechanism, revokes sessions/tokens, audits without secrets", async () => {
    const { statements, audit, deps } = harness();
    const result = await setWorkspaceOwnerPassword(
      { ...base, password: "NewPass-2026!", confirmPassword: "NewPass-2026!" }, deps as never);
    expect(result).toEqual({ ownerEmail: "owner@example.com", sessionsRevoked: 3 });

    const userUpdate = statements.find(s => s.text.includes("UPDATE TblUser"))!;
    const hash = userUpdate.inputs.find(i => i.name === "passwordHash")!.value as string;
    expect(hash).not.toContain("NewPass-2026!");
    await expect(verifyPassword("NewPass-2026!", hash)).resolves.toBe(true);

    expect(statements.some(s => s.text.includes("UPDATE TblSession") && s.text.includes("RevokedAtUtc"))).toBe(true);
    expect(statements.some(s => s.text.includes("UPDATE TblPasswordResetToken"))).toBe(true);

    const auditArg = JSON.stringify((audit.mock.calls[0] as unknown[])[0]);
    expect(auditArg).not.toContain("NewPass-2026!");
    expect(auditArg).not.toContain(hash);
    expect(auditArg).toContain("owner locked out");
  });

  it("fails when the workspace has no active owner", async () => {
    const { deps } = harness();
    await expect(setWorkspaceOwnerPassword(
      { ...base, password: "NewPass-2026!", confirmPassword: "NewPass-2026!" },
      { ...deps, findOwner: async () => null } as never)).rejects.toThrow();
  });
});
