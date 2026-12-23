import { describe, expect, it, vi } from "vitest";

const requireAdminMock = vi.fn();
const deleteMock = vi.fn(async (...args: unknown[]) => {
  void args;
  return { ok: true };
});
vi.mock("@/modules/platform-admin/service", () => ({
  requirePlatformAdmin: (...args: unknown[]) => requireAdminMock(...args),
}));
vi.mock("@/modules/platform-admin/delete-workspace", () => ({
  deleteWorkspacePermanently: (...args: unknown[]) => deleteMock(...args),
  previewWorkspaceDeletion: vi.fn(async () => ({})),
}));

import { POST } from "@/app/api/admin/subscriptions/[businessId]/delete-workspace/route";
import { ForbiddenError } from "@/lib/tenancy/errors";

const BUSINESS_ID = "11111111-1111-1111-1111-111111111111";

function request() {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirmSlug: "cut-salon" }),
  });
}

describe("delete-workspace route", () => {
  it("rejects non-admins and never calls deletion", async () => {
    requireAdminMock.mockRejectedValueOnce(new ForbiddenError("Platform admin access required"));
    const response = await POST(request(), { params: Promise.resolve({ businessId: BUSINESS_ID }) });
    expect(response.status).toBe(403);
    expect(deleteMock).not.toHaveBeenCalled();
    expect(requireAdminMock).toHaveBeenCalledWith({ roles: ["SUPER_ADMIN"] });
  });
});
