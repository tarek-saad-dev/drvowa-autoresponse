import { describe, expect, it, vi } from "vitest";

const requireAdminMock = vi.fn();
const setMock = vi.fn(async () => ({ ownerEmail: "o@example.com", sessionsRevoked: 1 }));
vi.mock("@/modules/platform-admin/service", () => ({
  requirePlatformAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));
vi.mock("@/modules/platform-admin/set-owner-password", () => ({
  setWorkspaceOwnerPassword: (...args: unknown[]) => setMock(...(args as [])),
}));

import { POST } from "@/app/api/admin/subscriptions/[businessId]/owner-password/route";
import { ForbiddenError } from "@/lib/tenancy/errors";

const BIZ = "11111111-1111-1111-1111-111111111111";
const request = () => new Request("http://localhost/api", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ password: "NewPass-2026!", confirmPassword: "NewPass-2026!", reason: "locked out" }),
});

describe("owner-password route", () => {
  it("rejects non-admins and never sets a password", async () => {
    requireAdminMock.mockRejectedValueOnce(new ForbiddenError("Platform admin access required"));
    const response = await POST(request(), { params: Promise.resolve({ businessId: BIZ }) });
    expect(response.status).toBe(403);
    expect(setMock).not.toHaveBeenCalled();
    expect(requireAdminMock).toHaveBeenCalledWith({ roles: ["SUPER_ADMIN"] });
  });
});
