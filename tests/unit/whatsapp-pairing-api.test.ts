import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError } from "@/lib/tenancy/errors";
import { resetRateLimitBucketsForTests } from "@/lib/security/rate-limit";
import { WhatsAppRuntimeError } from "@/modules/channels/runtime-client";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), key: vi.fn(), request: vi.fn() }));
vi.mock("@/lib/api/auth-context", () => ({ requireApiBusiness: mocks.auth }));
vi.mock("@/modules/channels/whatsapp-service", () => ({ getTrustedAccountKey: mocks.key }));
vi.mock("@/modules/channels/runtime-client", async (original) => ({
  ...await original<typeof import("@/modules/channels/runtime-client")>(),
  requestAccountPairingCode: mocks.request,
}));

import { POST } from "@/app/api/channels/whatsapp/pairing-code/route";

const phoneNumber = "12025550123"; // reserved fictional NANP number; runtime is mocked
function request(body: unknown = { phoneNumber }) {
  return new Request("http://localhost/api/channels/whatsapp/pairing-code", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  resetRateLimitBucketsForTests();
  mocks.auth.mockResolvedValue({ businessId: "business-a" });
  mocks.key.mockImplementation(async ({ businessId }) => businessId === "business-a" ? "fixture-a" : "fixture-b");
  mocks.request.mockResolvedValue("AB12CD34");
});

describe("phone pairing API authorization and isolation", () => {
  it("rejects unauthenticated access before lookup or runtime request", async () => {
    mocks.auth.mockRejectedValue(new AuthError());
    const result = await POST(request());
    expect(result.status).toBe(401);
    expect(mocks.key).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("rejects caller-supplied account and business identifiers", async () => {
    for (const extra of [{ accountKey: "fixture-b" }, { businessId: "business-b" }]) {
      expect((await POST(request({ phoneNumber, ...extra }))).status).toBe(400);
    }
    expect(mocks.key).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("uses only the authenticated tenant's trusted key and never caches successful codes", async () => {
    const a = await POST(request());
    expect(a.status).toBe(200);
    expect(a.headers.get("cache-control")).toBe("no-store");
    expect(await a.json()).toEqual({ pairingCode: "AB12CD34" });
    expect(mocks.key).toHaveBeenLastCalledWith({ businessId: "business-a" });
    expect(mocks.request).toHaveBeenLastCalledWith("fixture-a", phoneNumber);
    mocks.auth.mockResolvedValue({ businessId: "business-b" });
    expect((await POST(request())).status).toBe(200);
    expect(mocks.key).toHaveBeenLastCalledWith({ businessId: "business-b" });
    expect(mocks.request).toHaveBeenLastCalledWith("fixture-b", phoneNumber);
  });

  it("does not create a runtime request if the workspace has no linked account key", async () => {
    mocks.key.mockResolvedValue(null);
    const response = await POST(request());
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("PAIRING_NOT_READY");
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("validates number format before contacting the runtime", async () => {
    for (const invalid of ["", "0123456789", "+12025550123", "abc", "1234567890123456"]) {
      expect((await POST(request({ phoneNumber: invalid }))).status).toBe(400);
    }
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("limits requests independently per workspace", async () => {
    for (let i = 0; i < 5; i++) expect((await POST(request())).status).toBe(200);
    const blocked = await POST(request());
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();
    expect(mocks.request).toHaveBeenCalledTimes(5);
    mocks.auth.mockResolvedValue({ businessId: "business-b" });
    expect((await POST(request())).status).toBe(200);
    expect(mocks.request).toHaveBeenCalledTimes(6);
  });

  it("preserves runtime rejection when pairing is not ready and returns no code", async () => {
    mocks.request.mockRejectedValue(new WhatsAppRuntimeError("Pairing not ready", { status: 409, code: "PAIRING_NOT_READY" }));
    const response = await POST(request());
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body.code).toBe("PAIRING_NOT_READY");
    expect(body.pairingCode).toBeUndefined();
  });
});
