import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getAccountPairingCodeStatus,
  startAccountPairingCode,
} from "@/modules/channels/runtime-client";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("runtime pairing-code client contract", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("WHATSAPP_RUNTIME_BASE_URL", "http://runtime.test/");
    vi.stubEnv("DRVOWA_RUNTIME_TOKEN", "test-token");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("starts a generation and returns immediately while still starting", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true, state: "starting" }));
    await expect(startAccountPairingCode("acct key/1", "201012345678"))
      .resolves.toEqual({ state: "starting" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://runtime.test/api/accounts/acct%20key%2F1/pairing-code");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ phoneNumber: "201012345678" });
    expect(init.headers.Authorization).toBe("Bearer test-token");
  });

  it("reads the current state, including idle and a ready code", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, state: "idle" }));
    await expect(getAccountPairingCodeStatus("acct")).resolves.toEqual({ state: "idle" });

    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    fetchMock.mockResolvedValueOnce(jsonResponse({
      success: true, state: "code_ready", pairingCode: "abcd1234", expiresAt, extra: "dropped",
    }));
    await expect(getAccountPairingCodeStatus("acct"))
      .resolves.toEqual({ state: "code_ready", pairingCode: "ABCD1234", expiresAt });
    expect(fetchMock.mock.calls[0][1].method).toBe("GET");
  });

  it("rejects a code_ready payload without a valid code", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true, state: "code_ready" }));
    await expect(getAccountPairingCodeStatus("acct"))
      .rejects.toMatchObject({ code: "PAIRING_CODE_FAILED", status: 502 });
  });

  it("preserves the runtime error code without leaking its message", async () => {
    fetchMock.mockResolvedValue(jsonResponse({
      success: false,
      code: "ALREADY_REGISTERED",
      error: "session for 201012345678 code ABCD1234 Bearer test-token",
    }, 409));
    const error = await startAccountPairingCode("acct", "201012345678").catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "ALREADY_REGISTERED", status: 409 });
    const message = error instanceof Error ? error.message : "";
    expect(message).not.toContain("201012345678");
    expect(message).not.toContain("ABCD1234");
    expect(message).not.toContain("test-token");
  });
});
