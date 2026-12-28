import { describe, expect, it, vi } from "vitest";

import {
  changeWhatsAppNumber,
  ChangeNumberError,
  normalizeChangePhone,
  type ChangeNumberDeps,
} from "@/modules/channels/change-number";
import { WhatsAppRuntimeError } from "@/modules/channels/runtime-client";
import type { ChannelConnection } from "@/types/domain";

const OLD_PHONE = "201012345899";
const NEW_PHONE = "201198765432";
let seq = 0;

function connection(overrides: Partial<ChannelConnection> = {}): ChannelConnection {
  return {
    channelConnectionId: "22222222-2222-4222-8222-222222222222",
    businessId: "11111111-1111-4111-8111-111111111111",
    locationId: null,
    channel: "WHATSAPP",
    provider: "BAILEYS",
    externalAccountKey: "acct-key",
    displayName: "WhatsApp",
    maskedPhone: "+20 10*** **899",
    status: "ACTIVE",
    isActive: true,
    runtimeEngine: "BAILEYS_V7",
    compatibilityStatus: null,
    compatibilityReason: null,
    compatibilityUpdatedAt: null,
    recommendedRuntimeEngine: null,
    createdAtUtc: new Date(),
    updatedAtUtc: new Date(),
    ...overrides,
  };
}

function runtimeStatus(state: string, linkedPhone: string | null = OLD_PHONE) {
  return {
    accountKey: "acct-key",
    state,
    ready: state === "READY",
    qrAvailable: state === "QR_REQUIRED",
    lastConnectedAt: null,
    lastDisconnectAt: null,
    lastDisconnectCode: null,
    lastErrorCode: null,
    reconnectAttempts: 0,
    linkedPhone,
  };
}

function makeDeps(overrides: Partial<ChangeNumberDeps> = {}): ChangeNumberDeps {
  return {
    requireOwner: vi.fn(async () => ({})),
    ensureConnection: vi.fn(async () => connection()),
    listOtherConnections: vi.fn(async () => []),
    getStatus: vi.fn(async () => runtimeStatus("ERROR")),
    unlink: vi.fn(async () => runtimeStatus("STOPPED", null)),
    purge: vi.fn(async () => ({ existed: true, complete: true, failures: [] })),
    start: vi.fn(async () => runtimeStatus("QR_REQUIRED", null)),
    startPairingCode: vi.fn(async () => ({ state: "code_ready" as const, pairingCode: "ABCD1234" })),
    updateConnection: vi.fn(async () => ({})),
    audit: vi.fn(async () => ({})),
    ...overrides,
  };
}

function params(overrides: Record<string, unknown> = {}) {
  seq += 1;
  return {
    businessId: `11111111-1111-4111-8111-${String(seq).padStart(12, "0")}`,
    userId: "33333333-3333-4333-8333-333333333333",
    phoneNumber: NEW_PHONE,
    confirm: true,
    ...overrides,
  };
}

async function expectCode(promise: Promise<unknown>, code: string) {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ChangeNumberError);
  expect((error as ChangeNumberError).code).toBe(code);
  return error as ChangeNumberError;
}

describe("normalizeChangePhone", () => {
  it("accepts international formats and rejects local/invalid", () => {
    expect(normalizeChangePhone("+20 101 234 5899")).toBe(OLD_PHONE);
    expect(normalizeChangePhone("00201012345899")).toBe(OLD_PHONE);
    expect(normalizeChangePhone("01012345899")).toBeNull();
    expect(normalizeChangePhone("123")).toBeNull();
    expect(normalizeChangePhone("abcdefghij")).toBeNull();
    expect(normalizeChangePhone("")).toBeNull();
  });
});

describe("changeWhatsAppNumber", () => {
  it("error state: purges the old session, keeps the connection, starts pairing with a code", async () => {
    const deps = makeDeps();
    const result = await changeWhatsAppNumber(params(), deps);
    expect(deps.unlink).not.toHaveBeenCalled();
    expect(deps.purge).toHaveBeenCalledWith("acct-key");
    expect(deps.updateConnection).toHaveBeenCalledWith(
      expect.objectContaining({ maskedPhone: "+20 11*** **432" }),
    );
    expect(deps.start).toHaveBeenCalledWith("acct-key", { runtimeEngine: "BAILEYS_V7", rePair: true });
    expect(deps.startPairingCode).toHaveBeenCalledWith("acct-key", NEW_PHONE);
    expect(result.uiState).toBe("QR_REQUIRED");
    expect(result.pairing?.pairingCode).toBe("ABCD1234");
    expect(result.previousMaskedPhone).toBe("+20 10*** **899");
    expect(result.previousPhone).toBe(OLD_PHONE);
  });

  it("connected state: verified unlink first, then purge", async () => {
    const order: string[] = [];
    const deps = makeDeps({
      getStatus: vi.fn(async () => runtimeStatus("READY")),
      unlink: vi.fn(async () => { order.push("unlink"); return runtimeStatus("STOPPED", null); }),
      purge: vi.fn(async () => { order.push("purge"); return { existed: true, complete: true, failures: [] }; }),
    });
    await changeWhatsAppNumber(params(), deps);
    expect(order).toEqual(["unlink", "purge"]);
  });

  it("audit metadata carries masks only, never full numbers", async () => {
    const deps = makeDeps();
    await changeWhatsAppNumber(params(), deps);
    const calls = (deps.audit as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const [call] of calls) {
      const json = JSON.stringify(call.metadata);
      expect(json).not.toContain(OLD_PHONE);
      expect(json).not.toContain(NEW_PHONE);
    }
    expect(calls[0][0].action).toBe("whatsapp.change_number.requested");
  });

  it("rejects invalid number and missing explicit confirmation before any runtime call", async () => {
    const deps = makeDeps();
    await expectCode(changeWhatsAppNumber(params({ phoneNumber: "01012345899" }), deps), "CHANGE_NUMBER_INVALID");
    await expectCode(changeWhatsAppNumber(params({ confirm: false }), deps), "CHANGE_NUMBER_CONFIRM_REQUIRED");
    expect(deps.purge).not.toHaveBeenCalled();
  });

  it("owner only: non-owner is refused server-side", async () => {
    const deps = makeDeps({
      requireOwner: vi.fn(async () => { throw new Error("forbidden"); }),
    });
    const error = await expectCode(changeWhatsAppNumber(params(), deps), "CHANGE_NUMBER_OWNER_ONLY");
    expect(error.status).toBe(403);
    expect(deps.purge).not.toHaveBeenCalled();
  });

  it("refuses during an in-progress pairing unless cancellation is explicit", async () => {
    const deps = makeDeps({ getStatus: vi.fn(async () => runtimeStatus("QR_REQUIRED", null)) });
    await expectCode(changeWhatsAppNumber(params(), deps), "CHANGE_NUMBER_PAIRING_IN_PROGRESS");
    expect(deps.purge).not.toHaveBeenCalled();

    const cancelled = makeDeps({ getStatus: vi.fn(async () => runtimeStatus("QR_REQUIRED", null)) });
    const result = await changeWhatsAppNumber(params({ cancelInProgress: true }), cancelled);
    expect(result.uiState).toBe("QR_REQUIRED");
    expect(cancelled.purge).toHaveBeenCalled();
  });

  it("rejects the same number", async () => {
    const deps = makeDeps({ getStatus: vi.fn(async () => runtimeStatus("READY")) });
    await expectCode(
      changeWhatsAppNumber(params({ phoneNumber: OLD_PHONE }), deps),
      "CHANGE_NUMBER_SAME",
    );
    expect(deps.purge).not.toHaveBeenCalled();
  });

  it("rejects a number linked in another business (exact identity)", async () => {
    const deps = makeDeps({
      listOtherConnections: vi.fn(async () => [{
        businessId: "99999999-9999-4999-8999-999999999999",
        maskedPhone: "+20 11*** **432",
        externalAccountKey: "other-key",
        isActive: true,
        status: "ACTIVE" as const,
      }]),
      getStatus: vi.fn(async (key: string) =>
        key === "other-key" ? runtimeStatus("READY", NEW_PHONE) : runtimeStatus("ERROR")),
    });
    await expectCode(changeWhatsAppNumber(params(), deps), "CHANGE_NUMBER_IN_USE");
    expect(deps.purge).not.toHaveBeenCalled();
  });

  it("blocks an active mask match that cannot be disproven, allows a proven mask collision", async () => {
    const other = {
      businessId: "99999999-9999-4999-8999-999999999999",
      maskedPhone: "+20 11*** **432",
      externalAccountKey: "other-key",
      isActive: true,
      status: "ACTIVE" as const,
    };
    const unverifiable = makeDeps({
      listOtherConnections: vi.fn(async () => [other]),
      getStatus: vi.fn(async (key: string) => {
        if (key === "other-key") throw new Error("runtime down");
        return runtimeStatus("ERROR");
      }),
    });
    await expectCode(changeWhatsAppNumber(params(), unverifiable), "CHANGE_NUMBER_IN_USE");

    const collision = makeDeps({
      listOtherConnections: vi.fn(async () => [other]),
      getStatus: vi.fn(async (key: string) =>
        key === "other-key" ? runtimeStatus("READY", "201155500432") : runtimeStatus("ERROR")),
    });
    const result = await changeWhatsAppNumber(params(), collision);
    expect(result.uiState).toBe("QR_REQUIRED");
  });

  it("purge failure stops before pairing and offers rollback info", async () => {
    const deps = makeDeps({
      purge: vi.fn(async () => ({ existed: true, complete: false, failures: ["auth_dir_v7"] })),
    });
    const error = await expectCode(changeWhatsAppNumber(params(), deps), "CHANGE_NUMBER_PURGE_FAILED");
    expect(error.previousPhone).toBe(OLD_PHONE);
    expect(deps.start).not.toHaveBeenCalled();
    expect(deps.updateConnection).not.toHaveBeenCalled();
  });

  it("pairing start failure after purge reports stopped replies and rollback info", async () => {
    const deps = makeDeps({
      start: vi.fn(async () => {
        throw new WhatsAppRuntimeError("down", { status: 503, code: "RUNTIME_UNAVAILABLE" });
      }),
    });
    const error = await expectCode(changeWhatsAppNumber(params(), deps), "CHANGE_NUMBER_PAIRING_FAILED");
    expect(error.uiState).toBe("NOT_CONNECTED");
    expect(error.previousMaskedPhone).toBe("+20 10*** **899");
  });

  it("pairing-code failure falls back to QR with a warning, not a failed change", async () => {
    const deps = makeDeps({
      startPairingCode: vi.fn(async () => {
        throw new WhatsAppRuntimeError("no code", { status: 502, code: "PAIRING_CODE_FAILED" });
      }),
    });
    const result = await changeWhatsAppNumber(params(), deps);
    expect(result.pairing).toBeNull();
    expect(result.pairingWarning).toContain("QR");
    expect(result.uiState).toBe("QR_REQUIRED");
  });

  it("runtime probe failure aborts before anything destructive", async () => {
    const deps = makeDeps({
      getStatus: vi.fn(async () => {
        throw new WhatsAppRuntimeError("down", { status: 503, code: "RUNTIME_UNAVAILABLE" });
      }),
    });
    await expectCode(changeWhatsAppNumber(params(), deps), "CHANGE_NUMBER_RUNTIME_UNAVAILABLE");
    expect(deps.purge).not.toHaveBeenCalled();
    expect(deps.unlink).not.toHaveBeenCalled();
  });

  it("send-busy unlink aborts with a retryable conflict", async () => {
    const deps = makeDeps({
      getStatus: vi.fn(async () => runtimeStatus("READY")),
      unlink: vi.fn(async () => {
        throw new WhatsAppRuntimeError("busy", { status: 409, code: "UNLINK_SEND_BUSY" });
      }),
    });
    await expectCode(changeWhatsAppNumber(params(), deps), "CHANGE_NUMBER_SEND_BUSY");
    expect(deps.purge).not.toHaveBeenCalled();
  });

  it("a second concurrent change for the same business is refused", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const deps = makeDeps({
      purge: vi.fn(async () => {
        await gate;
        return { existed: true, complete: true, failures: [] };
      }),
    });
    const shared = params();
    const first = changeWhatsAppNumber(shared, deps);
    await vi.waitFor(() => expect(deps.purge).toHaveBeenCalled());
    await expectCode(changeWhatsAppNumber(shared, deps), "CHANGE_NUMBER_IN_PROGRESS");
    release();
    await first;
  });

  it("rollback re-links the old number through the same guarded flow", async () => {
    const deps = makeDeps({
      ensureConnection: vi.fn(async () => connection({ maskedPhone: "+20 11*** **432", status: "PENDING", isActive: false })),
      getStatus: vi.fn(async () => runtimeStatus("QR_REQUIRED", null)),
    });
    const result = await changeWhatsAppNumber(
      params({ phoneNumber: OLD_PHONE, cancelInProgress: true, rollback: true }),
      deps,
    );
    expect(result.maskedPhone).toBe("+20 10*** **899");
    const auditCalls = (deps.audit as ReturnType<typeof vi.fn>).mock.calls;
    expect(auditCalls[0][0].metadata.rollback).toBe(true);
  });
});
