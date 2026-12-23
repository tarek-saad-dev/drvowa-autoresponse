import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  businessId: "11111111-1111-4111-8111-111111111111",
  authError: null as Error | null,
  ensure: vi.fn(),
  trustedKey: vi.fn(),
  start: vi.fn(),
  status: vi.fn(),
}));

vi.mock("@/lib/api/auth-context", () => ({
  requireApiBusiness: async () => {
    if (mocks.authError) throw mocks.authError;
    return { businessId: mocks.businessId };
  },
}));
vi.mock("@/lib/api/http", () => ({
  jsonOk: (body: unknown, init?: { status?: number }) =>
    Response.json(body, { status: init?.status ?? 200 }),
  jsonError: (error: string, status: number, extra?: Record<string, unknown>) =>
    Response.json({ error, ...extra }, { status }),
  parseJsonBody: async (request: Request) => request.json(),
  handleApiError: (error: unknown) =>
    Response.json(
      { error: error instanceof Error ? error.message : "handled" },
      { status: error instanceof Error && error.message === "unauthorized" ? 401 : 500 },
    ),
}));
vi.mock("@/modules/channels/whatsapp-service", () => ({
  ensureWhatsAppConnection: mocks.ensure,
  getTrustedAccountKey: mocks.trustedKey,
}));
vi.mock("@/modules/channels/runtime-client", () => {
  class WhatsAppRuntimeError extends Error {
    readonly status: number;
    readonly code: string;
    constructor(message: string, options: { status: number; code: string }) {
      super(message);
      this.name = "WhatsAppRuntimeError";
      this.status = options.status;
      this.code = options.code;
    }
  }
  return {
    WhatsAppRuntimeError,
    startAccountPairingCode: mocks.start,
    getAccountPairingCodeStatus: mocks.status,
  };
});

import { GET, POST } from "@/app/api/channels/whatsapp/pairing-code/route";
import { WhatsAppRuntimeError } from "@/modules/channels/runtime-client";

let businessSeq = 0;
function post(body: unknown) {
  return POST(new Request("http://local/api/channels/whatsapp/pairing-code", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
}

describe("pairing-code API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authError = null;
    // Fresh business per test so the in-memory rate limiter never leaks over.
    businessSeq += 1;
    mocks.businessId = `11111111-1111-4111-8111-${String(businessSeq).padStart(12, "0")}`;
    mocks.ensure.mockResolvedValue({ externalAccountKey: "acct-key" });
    mocks.trustedKey.mockResolvedValue("acct-key");
    mocks.start.mockResolvedValue({ state: "starting" });
    mocks.status.mockResolvedValue({ state: "starting" });
  });

  it("starts a generation scoped to the authenticated business and returns its state", async () => {
    const response = await post({ phoneNumber: "201012345678" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ success: true, state: "starting" });
    expect(mocks.ensure).toHaveBeenCalledWith({ businessId: mocks.businessId });
    expect(mocks.start).toHaveBeenCalledWith("acct-key", "201012345678");
  });

  it("polls status through GET until code_ready, then connected", async () => {
    mocks.status
      .mockResolvedValueOnce({ state: "starting" })
      .mockResolvedValueOnce({ state: "code_ready", pairingCode: "ABCD1234", expiresAt: "2026-12-23T01:00:00.000Z" })
      .mockResolvedValueOnce({ state: "connected" });
    await expect((await GET()).json()).resolves.toEqual({ success: true, state: "starting" });
    await expect((await GET()).json()).resolves.toEqual({
      success: true, state: "code_ready", pairingCode: "ABCD1234", expiresAt: "2026-12-23T01:00:00.000Z",
    });
    await expect((await GET()).json()).resolves.toEqual({ success: true, state: "connected" });
    expect(mocks.trustedKey).toHaveBeenCalledWith({ businessId: mocks.businessId });
    expect(mocks.status).toHaveBeenCalledWith("acct-key");
  });

  it("returns idle from GET when the business has no connection yet", async () => {
    mocks.trustedKey.mockResolvedValue(null);
    await expect((await GET()).json()).resolves.toEqual({ success: true, state: "idle" });
    expect(mocks.status).not.toHaveBeenCalled();
  });

  it("surfaces expired/failed states with precise codes and no stale code", async () => {
    mocks.status.mockResolvedValue({ state: "expired" });
    await expect((await GET()).json()).resolves.toEqual({
      success: true, state: "expired", code: "PAIRING_CODE_EXPIRED",
    });
    mocks.start.mockResolvedValue({ state: "failed" });
    await expect((await post({ phoneNumber: "201012345678" })).json()).resolves.toEqual({
      success: true, state: "failed", code: "PAIRING_CODE_FAILED",
    });
    // A new code can be requested right after expiry/failure.
    mocks.start.mockResolvedValue({ state: "starting" });
    await expect((await post({ phoneNumber: "201012345678" })).json())
      .resolves.toEqual({ success: true, state: "starting" });
  });

  it("rejects an invalid phone number before touching the runtime", async () => {
    for (const phoneNumber of ["01012345678", "+201012345678", "123", "2010oops"]) {
      const response = await post({ phoneNumber });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ code: "PAIRING_PHONE_INVALID" });
    }
    expect(mocks.ensure).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("maps an already-registered session to a precise conflict", async () => {
    mocks.start.mockRejectedValue(new WhatsAppRuntimeError("WhatsApp pairing request failed", {
      status: 409, code: "ALREADY_REGISTERED",
    }));
    const response = await post({ phoneNumber: "201012345678" });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.code).toBe("PAIRING_ALREADY_REGISTERED");
    expect(body.error).toContain("مسجلة أصلًا");
    expect(JSON.stringify(body)).not.toContain("201012345678");
  });

  it("rate-limits repeated code requests with a precise error", async () => {
    for (let i = 0; i < 5; i += 1) {
      expect((await post({ phoneNumber: "201012345678" })).status).toBe(200);
    }
    const response = await post({ phoneNumber: "201012345678" });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBeTruthy();
    await expect(response.json()).resolves.toMatchObject({ code: "PAIRING_RATE_LIMITED" });
    expect(mocks.start).toHaveBeenCalledTimes(5);
  });

  it("requires authentication before any runtime work", async () => {
    mocks.authError = new Error("unauthorized");
    expect((await post({ phoneNumber: "201012345678" })).status).toBe(401);
    expect((await GET()).status).toBe(401);
    expect(mocks.ensure).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.status).not.toHaveBeenCalled();
  });
});
