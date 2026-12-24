import { describe, expect, it } from "vitest";
import { deriveConnectionStatus } from "@/modules/channels/connection-status";

const checkedAt = "2026-12-23T10:00:00.000Z";

describe("deriveConnectionStatus — single source of truth", () => {
  it("live READY overrides a stale DB ERROR (no Healthy/ERROR contradiction)", () => {
    const s = deriveConnectionStatus({
      dbStatus: "ERROR",
      isActive: false,
      liveState: "READY",
      liveReady: true,
      liveProbe: "ok",
      compatibilityStatus: "HEALTHY",
      inboundHealth: "healthy",
      reliabilityEvidence: "both",
      checkedAt,
    });
    expect(s.level).toBe("CONNECTED");
    expect(s.canSend).toBe(true);
    expect(s.headlineAr).not.toContain("ERROR");
    expect(s.reasonAr).toContain("تم تجاوزه");
    expect(s.fixStepAr).toBeNull();
    // Raw signals survive only as technical detail.
    expect(s.technical).toEqual({
      dbStatus: "ERROR",
      liveState: "READY",
      compatibilityStatus: "HEALTHY",
    });
  });

  it("historical HEALTHY never overrides a live disconnected socket", () => {
    const s = deriveConnectionStatus({
      dbStatus: "ACTIVE",
      isActive: true,
      liveState: "DISCONNECTED",
      liveReady: false,
      liveProbe: "ok",
      compatibilityStatus: "HEALTHY",
      lastDisconnectAt: "2026-12-23T09:00:00.000Z",
      checkedAt,
    });
    expect(s.level).toBe("DISCONNECTED");
    expect(s.canSend).toBe(false);
    expect(s.headlineAr).toContain("مفصول");
    expect(s.reasonAr).toContain("تاريخي");
    expect(s.fixStepAr).toContain("أعد ربط");
    expect(s.sinceAt).toBe("2026-12-23T09:00:00.000Z");
  });

  it("UNKNOWN compatibility on a connected socket is explained, not an error", () => {
    const s = deriveConnectionStatus({
      dbStatus: "ACTIVE",
      isActive: true,
      liveState: "READY",
      liveReady: true,
      liveProbe: "ok",
      compatibilityStatus: "UNKNOWN",
      inboundHealth: "unknown",
      checkedAt,
    });
    expect(s.level).toBe("CONNECTED_UNVERIFIED");
    expect(s.tone).not.toBe("danger");
    expect(s.headlineAr).not.toContain("Unknown");
    expect(s.reasonAr).toContain("مش خطأ ولا فصل");
    expect(s.fixStepAr).toContain("رسالة اختبار");
  });

  it("missing compatibility entirely is also unverified, never bare Unknown", () => {
    const s = deriveConnectionStatus({
      dbStatus: "ACTIVE",
      liveState: "READY",
      liveReady: true,
      liveProbe: "ok",
      compatibilityStatus: null,
      inboundHealth: "healthy",
      checkedAt,
    });
    expect(s.level).toBe("CONNECTED_UNVERIFIED");
    expect(s.headlineAr).not.toMatch(/unknown/i);
  });

  it("failed live probe is honestly unknown and resurrects no stale verdict", () => {
    for (const compatibilityStatus of ["HEALTHY", "UNKNOWN", null]) {
      const s = deriveConnectionStatus({
        dbStatus: "ERROR",
        isActive: false,
        liveState: null,
        liveProbe: "failed",
        compatibilityStatus,
        checkedAt,
      });
      expect(s.level).toBe("UNKNOWN");
      expect(s.canSend).toBe(false);
      expect(s.headlineAr).toContain("مش قادرين نؤكد");
      expect(s.reasonAr).toContain("مش معناه إن الرقم مفصول ولا إنه شغال");
      expect(s.reasonAr).toContain("كان مسجلًا كخطأ");
      expect(s.fixStepAr).toBeTruthy();
    }
  });

  it("DEGRADED_CRYPTO on a ready socket is degraded with a fix step, not disconnected", () => {
    const s = deriveConnectionStatus({
      dbStatus: "ACTIVE",
      liveState: "READY",
      liveReady: true,
      liveProbe: "ok",
      compatibilityStatus: "DEGRADED_CRYPTO",
      inboundHealth: "healthy",
      checkedAt,
    });
    expect(s.level).toBe("DEGRADED");
    expect(s.canSend).toBe(true);
    expect(s.reasonAr).toContain("فك تشفير");
    expect(s.fixStepAr).toContain("ما تفصلش الرقم");
  });

  it("degraded inbound delivery wins over HEALTHY compatibility", () => {
    const s = deriveConnectionStatus({
      dbStatus: "ACTIVE",
      liveState: "READY",
      liveReady: true,
      liveProbe: "ok",
      compatibilityStatus: "HEALTHY",
      inboundHealth: "degraded",
      checkedAt,
    });
    expect(s.level).toBe("DEGRADED");
  });

  it("SUSPECT compatibility is unverified with the single-failure reason", () => {
    const s = deriveConnectionStatus({
      dbStatus: "ACTIVE",
      liveState: "READY",
      liveReady: true,
      liveProbe: "ok",
      compatibilityStatus: "SUSPECT",
      inboundHealth: "healthy",
      checkedAt,
    });
    expect(s.level).toBe("CONNECTED_UNVERIFIED");
    expect(s.reasonAr).toContain("إخفاقًا واحدًا");
  });

  it("LOGGED_OUT and QR_REQUIRED require action with re-pair instructions", () => {
    for (const liveState of ["LOGGED_OUT", "QR_REQUIRED"]) {
      const s = deriveConnectionStatus({
        dbStatus: "DISCONNECTED",
        isActive: false,
        liveState,
        liveReady: false,
        liveProbe: "ok",
        compatibilityStatus: "HEALTHY",
        checkedAt,
      });
      expect(s.level).toBe("ACTION_REQUIRED");
      expect(s.fixStepAr).toContain("QR");
      expect(s.reasonAr).toContain("تاريخي");
    }
  });

  it("SOCKET_REVIEW incident escalates a disconnect to action-required", () => {
    const s = deriveConnectionStatus({
      dbStatus: "ACTIVE",
      liveState: "DISCONNECTED",
      liveReady: false,
      liveProbe: "ok",
      openIncidentCodes: ["SOCKET_REVIEW"],
      checkedAt,
    });
    expect(s.level).toBe("ACTION_REQUIRED");
    expect(s.reasonAr).toContain("مش هيرجع لوحده");
  });

  it("CONNECTING is transient, STOPPED is intentionally off, neither claims canSend", () => {
    const connecting = deriveConnectionStatus({
      dbStatus: "ACTIVE",
      liveState: "CONNECTING",
      liveReady: false,
      liveProbe: "ok",
      checkedAt,
    });
    expect(connecting.level).toBe("CONNECTING");
    expect(connecting.canSend).toBe(false);

    const stopped = deriveConnectionStatus({
      dbStatus: "DISCONNECTED",
      liveState: "STOPPED",
      liveReady: false,
      liveProbe: "ok",
      checkedAt,
    });
    expect(stopped.level).toBe("NOT_CONNECTED");
    expect(stopped.tone).toBe("neutral");
  });

  it("never-paired and pending rows are NOT_CONNECTED with a start step", () => {
    expect(
      deriveConnectionStatus({ dbStatus: null, liveProbe: "not_attempted" }).level,
    ).toBe("NOT_CONNECTED");
    const pending = deriveConnectionStatus({
      dbStatus: "PENDING",
      liveProbe: "not_attempted",
    });
    expect(pending.level).toBe("NOT_CONNECTED");
    expect(pending.fixStepAr).toBeTruthy();
  });

  it("runtime-disabled is blamed on the server, not the customer", () => {
    const s = deriveConnectionStatus({
      dbStatus: "ACTIVE",
      liveProbe: "failed",
      runtimeDisabled: true,
      checkedAt,
    });
    expect(s.level).toBe("UNKNOWN");
    expect(s.reasonAr).toContain("مش عطل في رقمك");
  });

  it("READY state without ready flag is not claimed as connected", () => {
    const s = deriveConnectionStatus({
      dbStatus: "ACTIVE",
      liveState: "READY",
      liveReady: false,
      liveProbe: "ok",
      compatibilityStatus: "HEALTHY",
      checkedAt,
    });
    expect(s.level).not.toBe("CONNECTED");
    expect(s.canSend).toBe(false);
  });

  it("every level carries Arabic headline, reason, and a fix step unless healthy", () => {
    const inputs = [
      { dbStatus: null, liveProbe: "not_attempted" as const },
      { dbStatus: "ACTIVE", liveProbe: "failed" as const },
      { dbStatus: "ACTIVE", liveState: "READY", liveReady: true, liveProbe: "ok" as const, compatibilityStatus: "HEALTHY", inboundHealth: "healthy" as const, reliabilityEvidence: "both" },
      { dbStatus: "ACTIVE", liveState: "READY", liveReady: true, liveProbe: "ok" as const, compatibilityStatus: "UNKNOWN" },
      { dbStatus: "ACTIVE", liveState: "READY", liveReady: true, liveProbe: "ok" as const, compatibilityStatus: "DEGRADED_CRYPTO" },
      { dbStatus: "ACTIVE", liveState: "CONNECTING", liveReady: false, liveProbe: "ok" as const },
      { dbStatus: "ACTIVE", liveState: "LOGGED_OUT", liveReady: false, liveProbe: "ok" as const },
      { dbStatus: "ACTIVE", liveState: "ERROR", liveReady: false, liveProbe: "ok" as const },
    ];
    for (const input of inputs) {
      const s = deriveConnectionStatus({ ...input, checkedAt });
      expect(s.headlineAr.length).toBeGreaterThan(3);
      expect(s.reasonAr.length).toBeGreaterThan(10);
      expect(s.headlineAr).not.toMatch(/Healthy|Unknown|ERROR/);
      if (s.level !== "CONNECTED") expect(s.fixStepAr).toBeTruthy();
      expect(s.checkedAt).toBe(checkedAt);
    }
  });
});
