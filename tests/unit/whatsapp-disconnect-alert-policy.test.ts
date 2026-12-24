import { describe, expect, it } from "vitest";
import {
  ALERT_STAGES,
  DISCONNECT_GRACE_MS,
  INITIAL_COOLDOWN_MS,
  classifySessionObservation,
  disconnectAlertCopy,
  disconnectReference,
  incidentLabelAr,
  initialDueAtMs,
  nextDueNotification,
  type IncidentAlertState,
} from "@/modules/reliability/whatsapp-disconnect-alert-policy";

const NOW = Date.parse("2026-12-23T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

function obs(over: Partial<Parameters<typeof classifySessionObservation>[0]> = {}) {
  return classifySessionObservation({
    dbStatus: "ACTIVE",
    isActive: true,
    liveState: "DISCONNECTED",
    liveReady: false,
    lastConnectedAt: iso(NOW - 3_600_000),
    lastDisconnectAt: iso(NOW - 10_000),
    nowMs: NOW,
    ...over,
  });
}

describe("classifySessionObservation — transitions", () => {
  it("READY resolves an open episode", () => {
    expect(obs({ liveState: "READY", liveReady: true })).toEqual({
      action: "resolve",
      reason: "live_ready",
    });
  });

  it("fresh transient disconnect opens an episode but does not page immediately", () => {
    const d = obs();
    expect(d).toMatchObject({ action: "open", code: "DISCONNECTED", immediate: false });
  });

  it("disconnect sustained past grace pages immediately", () => {
    const d = obs({ lastDisconnectAt: iso(NOW - DISCONNECT_GRACE_MS) });
    expect(d).toMatchObject({ action: "open", code: "DISCONNECTED_SUSTAINED", immediate: true });
  });

  it("LOGGED_OUT / QR_REQUIRED on a paired row are terminal-immediate", () => {
    for (const liveState of ["LOGGED_OUT", "QR_REQUIRED"]) {
      expect(obs({ liveState, dbStatus: "DISCONNECTED", isActive: false })).toMatchObject({
        action: "open",
        code: liveState,
        immediate: true,
      });
    }
  });

  it("QR during first pairing (PENDING, never paired) never alerts", () => {
    expect(obs({ liveState: "QR_REQUIRED", dbStatus: "PENDING", isActive: false })).toMatchObject({
      action: "none",
    });
  });

  it("intentional stop and admin-disable never alert", () => {
    expect(obs({ liveState: "STOPPED", dbStatus: "DISCONNECTED", isActive: false })).toMatchObject({
      action: "none",
      reason: "intentionally_stopped",
    });
    expect(obs({ dbStatus: "INACTIVE", isActive: false })).toMatchObject({
      action: "none",
      reason: "admin_disabled",
    });
    expect(obs({ liveState: "LOGGED_OUT", dbStatus: "INACTIVE", isActive: false })).toMatchObject({
      action: "none",
    });
  });

  it("disconnect of a row not expected to be connected does not alert", () => {
    expect(obs({ dbStatus: "DISCONNECTED", isActive: false })).toMatchObject({
      action: "none",
      reason: "not_expected_connected",
    });
    expect(obs({ dbStatus: "PENDING", isActive: false, liveState: "ERROR" })).toMatchObject({
      action: "none",
    });
  });

  it("DB ERROR rows are expected-connected and alert on live disconnect", () => {
    expect(obs({ dbStatus: "ERROR", isActive: false })).toMatchObject({ action: "open" });
  });

  it("CONNECTING within grace is churn; CONNECTING past grace is an episode", () => {
    expect(obs({ liveState: "CONNECTING" })).toMatchObject({
      action: "none",
      reason: "reconnecting_within_grace",
    });
    expect(
      obs({ liveState: "CONNECTING", lastDisconnectAt: iso(NOW - DISCONNECT_GRACE_MS - 1) }),
    ).toMatchObject({ action: "open", immediate: true });
  });

  it("SOCKET_REVIEW incident code is terminal-immediate", () => {
    expect(obs({ liveState: "CONNECTING", activeIncidentCodes: ["SOCKET_REVIEW"] })).toMatchObject({
      action: "open",
      code: "SOCKET_REVIEW",
      immediate: true,
    });
  });

  it("episode reference is stable across reconnect retries, new after recovery", () => {
    const a = disconnectReference("chan", iso(NOW - 3_600_000));
    expect(disconnectReference("chan", iso(NOW - 3_600_000))).toBe(a);
    expect(disconnectReference("chan", iso(NOW))).not.toBe(a);
    expect(disconnectReference("other", iso(NOW - 3_600_000))).not.toBe(a);
    expect(disconnectReference("chan", null)).toContain("never");
  });
});

function incident(over: Partial<IncidentAlertState> = {}): IncidentAlertState {
  return {
    kind: "WHATSAPP_DISCONNECTED",
    detailCode: "DISCONNECTED_SUSTAINED",
    detectedAtMs: NOW,
    resolvedAtMs: null,
    recordedStages: [],
    sentStages: [],
    lastInitialSentAtMs: null,
    ...over,
  };
}

describe("nextDueNotification — escalation, dedupe, cooldown", () => {
  it("INITIAL is due at detection for sustained/terminal/runtime incidents", () => {
    expect(nextDueNotification(incident(), NOW)).toEqual({
      stage: "INITIAL",
      suppressedByCooldown: false,
    });
    expect(nextDueNotification(incident({ detailCode: "LOGGED_OUT" }), NOW)?.stage).toBe("INITIAL");
    expect(
      nextDueNotification(
        incident({ kind: "WHATSAPP_RUNTIME_INCIDENT", detailCode: "PEER_CRYPTO" }),
        NOW,
      )?.stage,
    ).toBe("INITIAL");
  });

  it("fresh transient disconnect waits out the grace before INITIAL", () => {
    const fresh = incident({ detailCode: "DISCONNECTED" });
    expect(initialDueAtMs(fresh)).toBe(NOW + DISCONNECT_GRACE_MS);
    expect(nextDueNotification(fresh, NOW + DISCONNECT_GRACE_MS - 1)).toBeNull();
    expect(nextDueNotification(fresh, NOW + DISCONNECT_GRACE_MS)?.stage).toBe("INITIAL");
  });

  it("escalates at 1h / 24h / 72h and then goes silent", () => {
    const stages = ALERT_STAGES.map((s) => s.stage);
    let recorded: IncidentAlertState["recordedStages"] = ["INITIAL"];
    const at = (ms: number) =>
      nextDueNotification(incident({ recordedStages: recorded, sentStages: recorded }), NOW + ms);
    expect(at(59 * 60_000)).toBeNull();
    expect(at(60 * 60_000)?.stage).toBe("ESCALATION_1H");
    recorded = ["INITIAL", "ESCALATION_1H"];
    expect(at(23 * 3_600_000)).toBeNull();
    expect(at(24 * 3_600_000)?.stage).toBe("ESCALATION_24H");
    recorded = [...recorded, "ESCALATION_24H"];
    expect(at(71 * 3_600_000)).toBeNull();
    expect(at(72 * 3_600_000)?.stage).toBe("ESCALATION_72H");
    recorded = [...recorded, "ESCALATION_72H"];
    expect(at(30 * 24 * 3_600_000)).toBeNull();
    expect(stages).toEqual(["INITIAL", "ESCALATION_1H", "ESCALATION_24H", "ESCALATION_72H"]);
  });

  it("dedupe: a recorded stage never fires again", () => {
    const inc = incident({ recordedStages: ["INITIAL"], sentStages: ["INITIAL"] });
    expect(nextDueNotification(inc, NOW)).toBeNull();
    expect(nextDueNotification(inc, NOW + 30 * 60_000)).toBeNull();
  });

  it("scanner downtime never bursts: only the highest due stage fires", () => {
    // First seen already 2 days old: INITIAL and 1h are skipped, 24h fires.
    const old = incident({ detectedAtMs: NOW - 48 * 3_600_000 });
    expect(nextDueNotification(old, NOW)?.stage).toBe("ESCALATION_24H");
    const after = incident({
      detectedAtMs: NOW - 48 * 3_600_000,
      recordedStages: ["ESCALATION_24H"],
      sentStages: ["ESCALATION_24H"],
    });
    expect(nextDueNotification(after, NOW)).toBeNull();
  });

  it("flap cooldown suppresses a repeat INITIAL but not escalations or terminal", () => {
    const flapping = incident({ lastInitialSentAtMs: NOW - 5 * 60_000 });
    expect(nextDueNotification(flapping, NOW)).toEqual({
      stage: "INITIAL",
      suppressedByCooldown: true,
    });
    // After the cooldown window a new episode pages normally.
    expect(
      nextDueNotification(incident({ lastInitialSentAtMs: NOW - INITIAL_COOLDOWN_MS }), NOW),
    ).toEqual({ stage: "INITIAL", suppressedByCooldown: false });
    // Terminal episodes always page, cooldown or not.
    expect(
      nextDueNotification(
        incident({ detailCode: "LOGGED_OUT", lastInitialSentAtMs: NOW - 60_000 }),
        NOW,
      ),
    ).toEqual({ stage: "INITIAL", suppressedByCooldown: false });
    // A suppressed INITIAL (recorded SKIPPED) does not block the 1h escalation.
    const suppressed = incident({
      recordedStages: ["INITIAL"],
      sentStages: [],
      lastInitialSentAtMs: NOW - 5 * 60_000,
    });
    expect(nextDueNotification(suppressed, NOW + 3_600_000)?.stage).toBe("ESCALATION_1H");
  });

  it("RECOVERED fires once, only if an earlier page was actually sent", () => {
    const resolved = incident({
      resolvedAtMs: NOW + 3_600_000,
      recordedStages: ["INITIAL"],
      sentStages: ["INITIAL"],
    });
    expect(nextDueNotification(resolved, NOW + 3_600_000)?.stage).toBe("RECOVERED");
    const done = incident({
      resolvedAtMs: NOW + 3_600_000,
      recordedStages: ["INITIAL", "RECOVERED"],
      sentStages: ["INITIAL", "RECOVERED"],
    });
    expect(nextDueNotification(done, NOW + 7_200_000)).toBeNull();
    // Sub-grace flap that never paged: silent recovery.
    const silent = incident({ resolvedAtMs: NOW + 45_000 });
    expect(nextDueNotification(silent, NOW + 45_000)).toBeNull();
    // INITIAL recorded but skipped/failed everywhere: still silent.
    const skipped = incident({
      resolvedAtMs: NOW + 3_600_000,
      recordedStages: ["INITIAL"],
      sentStages: [],
    });
    expect(nextDueNotification(skipped, NOW + 3_600_000)).toBeNull();
  });

  it("intentionally stopped closure never pages RECOVERED", () => {
    const stopped = incident({
      resolvedAtMs: NOW + 3_600_000,
      detailCode: "INTENTIONALLY_STOPPED",
      recordedStages: ["INITIAL"],
      sentStages: ["INITIAL"],
    });
    expect(nextDueNotification(stopped, NOW + 3_600_000)).toBeNull();
  });

  it("open incident resolved before INITIAL grace never pages at all", () => {
    const fresh = incident({ detailCode: "DISCONNECTED", resolvedAtMs: NOW + 45_000 });
    expect(nextDueNotification(fresh, NOW + 45_000)).toBeNull();
    expect(nextDueNotification(fresh, NOW + 24 * 3_600_000)).toBeNull();
  });
});

describe("alert copy", () => {
  it("customer copy names the problem, age, impact and fix step in Arabic", () => {
    const copy = disconnectAlertCopy({
      audience: "CUSTOMER",
      stage: "ESCALATION_24H",
      kind: "WHATSAPP_DISCONNECTED",
      detailCode: "LOGGED_OUT",
      businessName: "CUT Salon",
      detectedAtMs: NOW - 24 * 3_600_000,
      nowMs: NOW,
      appUrl: "https://app.drvotech.com/dashboard/whatsapp",
    });
    expect(copy.subject).toContain("CUT Salon");
    expect(copy.textBody).toContain("تصعيد");
    expect(copy.textBody).toContain("يوم");
    expect(copy.textBody).toContain("خطوة الإصلاح");
    expect(copy.textBody).toContain("https://app.drvotech.com/dashboard/whatsapp");
  });

  it("admin and recovered copy are distinct; labels cover runtime codes", () => {
    const admin = disconnectAlertCopy({
      audience: "ADMIN",
      stage: "INITIAL",
      kind: "WHATSAPP_RUNTIME_INCIDENT",
      detailCode: "INBOUND_WORKER_STOPPED",
      businessName: "Biz",
      detectedAtMs: NOW,
      nowMs: NOW,
      appUrl: "https://app.drvotech.com/admin/whatsapp",
    });
    expect(admin.textBody).toContain("استقبال رسائل واتساب");
    const recovered = disconnectAlertCopy({
      audience: "CUSTOMER",
      stage: "RECOVERED",
      kind: "WHATSAPP_DISCONNECTED",
      detailCode: "DISCONNECTED_SUSTAINED",
      businessName: "Biz",
      detectedAtMs: NOW - 3_600_000,
      nowMs: NOW,
      appUrl: "https://app.drvotech.com/dashboard/whatsapp",
    });
    expect(recovered.subject).toContain("رجع اتصال واتساب");
    expect(incidentLabelAr("WHATSAPP_DISCONNECTED", "SOCKET_REVIEW")).toContain("توقفت");
    expect(incidentLabelAr("WHATSAPP_RUNTIME_INCIDENT", "PEER_CRYPTO")).toContain("تشفير");
    expect(incidentLabelAr("OTHER", null)).toBe("حادثة موثوقية");
  });
});
