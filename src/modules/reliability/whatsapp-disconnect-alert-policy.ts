/**
 * Pure policy for WhatsApp disconnect / open-incident alerting.
 *
 * Existing infrastructure this builds on (do not duplicate):
 * - TblReliabilityIncident is the durable incident ledger, written by
 *   scanWhatsAppIncidentAlerts (runtime incidentMonitor) and the
 *   reliability audit. Its unique (BusinessID, IncidentKind, ReferenceKey)
 *   key is the incident-level dedupe.
 * - This module decides, deterministically and without I/O:
 *   1. whether a live session observation is a disconnect episode worth
 *      opening an incident for (transition classification + anti-flap
 *      grace), and when it has recovered;
 *   2. which notification stage is due for an incident by age
 *      (INITIAL → 1h → 24h → 72h, then silence), with dedupe against
 *      already-notified stages and a flap cooldown on repeat INITIALs;
 *   3. the Arabic alert copy per audience/stage.
 * Delivery (email / alternate-channel WhatsApp / in-app ledger rows) lives
 * in whatsapp-disconnect-alert-service.ts and is fail-open.
 */

export const DISCONNECT_INCIDENT_KIND = "WHATSAPP_DISCONNECTED";
export const RUNTIME_INCIDENT_KIND = "WHATSAPP_RUNTIME_INCIDENT";

/** Incident kinds that page the customer owner and platform admins. */
export const ALERTABLE_INCIDENT_KINDS = [
  DISCONNECT_INCIDENT_KIND,
  RUNTIME_INCIDENT_KIND,
] as const;

/**
 * A transient disconnect must persist this long before the first page.
 * A 45-second self-healing reconnect was observed in production audits;
 * paging for that trains owners to ignore alerts. Terminal states
 * (LOGGED_OUT, QR_REQUIRED after pairing, SOCKET_REVIEW) page immediately
 * because they never self-heal.
 */
export const DISCONNECT_GRACE_MS = 120_000;

/** Escalation schedule by incident age. After 72h: no more pages. */
export const ALERT_STAGES = [
  { stage: "INITIAL", afterMs: 0 },
  { stage: "ESCALATION_1H", afterMs: 60 * 60_000 },
  { stage: "ESCALATION_24H", afterMs: 24 * 60 * 60_000 },
  { stage: "ESCALATION_72H", afterMs: 72 * 60 * 60_000 },
] as const;
export type AlertStage = (typeof ALERT_STAGES)[number]["stage"] | "RECOVERED";

/**
 * Flap cooldown: at most one INITIAL page per channel per window, unless
 * the new episode is terminal. Escalation stages of a suppressed episode
 * still fire on schedule — a channel that keeps flapping for an hour is
 * exactly what the 1h escalation exists for.
 */
export const INITIAL_COOLDOWN_MS = 30 * 60_000;

const TERMINAL_CODES = new Set([
  "LOGGED_OUT",
  "QR_REQUIRED",
  "SOCKET_REVIEW",
]);

export function isTerminalIncidentCode(code: string | null | undefined): boolean {
  return Boolean(code && TERMINAL_CODES.has(code));
}

/**
 * Stable episode identity: a disconnect episode is "everything since the
 * last successful connection". Reconnect retries that update
 * lastDisconnectAt therefore stay in the same episode (one incident, one
 * INITIAL), while a genuine recovery followed by a new disconnect starts
 * a new episode.
 */
export function disconnectReference(
  channelId: string,
  lastConnectedAt: string | null | undefined,
): string {
  return `wa-disc:${channelId}:${lastConnectedAt ?? "never"}`;
}

export type SessionObservation = {
  /** Durable TblChannelConnection.Status. */
  dbStatus: string;
  isActive: boolean;
  /** Live runtime socket state. */
  liveState: string;
  liveReady: boolean;
  lastConnectedAt?: string | null;
  lastDisconnectAt?: string | null;
  /** Runtime incident codes currently active (e.g. SOCKET_REVIEW). */
  activeIncidentCodes?: string[];
  nowMs: number;
};

export type DisconnectDecision =
  | { action: "none"; reason: string }
  | { action: "open"; code: string; immediate: boolean; sustained: boolean }
  | { action: "resolve"; reason: string };

function parseMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

/**
 * Classify one live observation of a session that is expected to be
 * connected. Intentional stops never alert: STOPPED (user/admin stopped
 * or unlinked), INACTIVE (admin-disabled), and never-paired PENDING rows
 * are all "none" unless the live state proves a paired session was lost
 * (LOGGED_OUT / QR_REQUIRED on a previously paired row).
 */
export function classifySessionObservation(
  obs: SessionObservation,
): DisconnectDecision {
  const live = obs.liveState.toUpperCase();
  const db = obs.dbStatus.toUpperCase();

  if (live === "READY" && obs.liveReady) {
    return { action: "resolve", reason: "live_ready" };
  }
  if (db === "INACTIVE") {
    return { action: "none", reason: "admin_disabled" };
  }
  if (live === "STOPPED") {
    return { action: "none", reason: "intentionally_stopped" };
  }

  const wasPaired =
    db === "ACTIVE" || db === "ERROR" || db === "DISCONNECTED" || obs.isActive;
  const expectedConnected = db === "ACTIVE" || db === "ERROR" || obs.isActive;

  // Terminal: the paired session is gone and only re-pairing fixes it.
  if (live === "LOGGED_OUT" || live === "QR_REQUIRED") {
    if (!wasPaired) return { action: "none", reason: "pairing_in_progress" };
    return { action: "open", code: live, immediate: true, sustained: true };
  }

  if ((obs.activeIncidentCodes ?? []).includes("SOCKET_REVIEW")) {
    if (!expectedConnected) return { action: "none", reason: "not_expected_connected" };
    return { action: "open", code: "SOCKET_REVIEW", immediate: true, sustained: true };
  }

  if (live === "DISCONNECTED" || live === "ERROR" || live === "CONNECTING" || live === "STARTING") {
    if (!expectedConnected) {
      return { action: "none", reason: "not_expected_connected" };
    }
    // CONNECTING/STARTING is normal reconnect churn; it only becomes a
    // disconnect episode once it has clearly outlived the grace window
    // since the last disconnect. DISCONNECTED/ERROR open immediately as
    // an observed episode, but the INITIAL page waits out the grace
    // (see initialDueAtMs) unless already sustained.
    const disconnectMs = parseMs(obs.lastDisconnectAt);
    const sustained =
      disconnectMs != null && obs.nowMs - disconnectMs >= DISCONNECT_GRACE_MS;
    if ((live === "CONNECTING" || live === "STARTING") && !sustained) {
      return { action: "none", reason: "reconnecting_within_grace" };
    }
    return {
      action: "open",
      code: sustained ? `${live}_SUSTAINED` : live,
      immediate: sustained,
      sustained,
    };
  }

  return { action: "none", reason: "unclassified_state" };
}

/**
 * When the INITIAL page for an incident becomes due. Terminal and
 * already-sustained episodes page at detection; a freshly observed
 * transient disconnect waits out the grace so self-healing flaps stay
 * silent. Runtime-monitor incidents already passed their own sustained
 * threshold before being recorded, so they page at detection.
 */
export function initialDueAtMs(incident: {
  kind: string;
  detailCode: string | null;
  detectedAtMs: number;
}): number {
  if (incident.kind === RUNTIME_INCIDENT_KIND) return incident.detectedAtMs;
  if (isTerminalIncidentCode(incident.detailCode)) return incident.detectedAtMs;
  if (incident.detailCode?.endsWith("_SUSTAINED")) return incident.detectedAtMs;
  return incident.detectedAtMs + DISCONNECT_GRACE_MS;
}

export type IncidentAlertState = {
  kind: string;
  detailCode: string | null;
  detectedAtMs: number;
  /** Null while open. */
  resolvedAtMs: number | null;
  /** Stages already recorded in the notification ledger (any status). */
  recordedStages: AlertStage[];
  /** Stages whose notification actually reached a channel (SENT). */
  sentStages: AlertStage[];
  /**
   * When the last INITIAL page for this channel (a different episode) was
   * sent, for flap cooldown. Null when none / unknown.
   */
  lastInitialSentAtMs?: number | null;
};

export type DueNotification =
  | { stage: AlertStage; suppressedByCooldown: false }
  | { stage: "INITIAL"; suppressedByCooldown: true };

/**
 * The single next notification due for an incident, or null.
 *
 * - Open incident: the highest stage whose age threshold has passed and
 *   that is newer than every recorded stage. If the scanner was down and
 *   several stages became due at once, only the highest fires — never a
 *   burst of INITIAL+1h+24h pages for the same episode.
 * - INITIAL inside the flap cooldown (and not terminal) is reported as
 *   suppressed so the caller records it as SKIPPED instead of paging;
 *   later escalation stages are unaffected.
 * - Resolved incident: one RECOVERED page, only if an earlier stage was
 *   actually sent (a sub-grace flap that never paged stays silent).
 * - After ESCALATION_72H an open incident pages no more; it remains
 *   visible in-app / in the admin list until resolved.
 */
export function nextDueNotification(
  incident: IncidentAlertState,
  nowMs: number,
): DueNotification | null {
  const recorded = new Set(incident.recordedStages);

  if (incident.resolvedAtMs != null) {
    if (recorded.has("RECOVERED")) return null;
    // Closed because the session was intentionally stopped / admin-disabled:
    // that is not a recovery and must not page "connection is back".
    if (incident.detailCode === "INTENTIONALLY_STOPPED") return null;
    const pagedBefore = incident.sentStages.some((s) => s !== "RECOVERED");
    return pagedBefore
      ? { stage: "RECOVERED", suppressedByCooldown: false }
      : null;
  }

  const ageMs = nowMs - incident.detectedAtMs;
  const highestRecordedIndex = ALERT_STAGES.reduce(
    (max, s, i) => (recorded.has(s.stage) ? Math.max(max, i) : max),
    -1,
  );

  let dueIndex = -1;
  for (let i = 0; i < ALERT_STAGES.length; i++) {
    const { stage, afterMs } = ALERT_STAGES[i];
    const dueAtMs =
      stage === "INITIAL"
        ? initialDueAtMs(incident)
        : incident.detectedAtMs + afterMs;
    if (nowMs >= dueAtMs && i > highestRecordedIndex) dueIndex = i;
    void ageMs;
  }
  if (dueIndex < 0) return null;

  const stage = ALERT_STAGES[dueIndex].stage;
  if (
    stage === "INITIAL" &&
    !isTerminalIncidentCode(incident.detailCode) &&
    incident.lastInitialSentAtMs != null &&
    nowMs - incident.lastInitialSentAtMs < INITIAL_COOLDOWN_MS
  ) {
    return { stage: "INITIAL", suppressedByCooldown: true };
  }
  return { stage, suppressedByCooldown: false };
}

/** Arabic incident label shared by in-app lists and alert copy. */
export function incidentLabelAr(kind: string, detailCode: string | null): string {
  if (kind === DISCONNECT_INCIDENT_KIND) {
    switch (detailCode) {
      case "LOGGED_OUT":
        return "انتهت جلسة واتساب من الموبايل ومحتاجة إعادة ربط";
      case "QR_REQUIRED":
        return "واتساب محتاج مسح QR لإعادة الربط";
      case "SOCKET_REVIEW":
        return "اتصال واتساب انقطع وإعادة الاتصال التلقائية توقفت";
      default:
        return "اتصال واتساب مفصول";
    }
  }
  if (kind === RUNTIME_INCIDENT_KIND) {
    switch (detailCode) {
      case "SOCKET_REVIEW":
        return "اتصال واتساب محتاج مراجعة (إعادة الاتصال التلقائية توقفت)";
      case "SOCKET_RECONNECTING":
        return "اتصال واتساب بيحاول يرجع من فترة طويلة";
      case "PEER_CRYPTO":
      case "PEER_CRYPTO_UNRESOLVED":
        return "مشكلة في فك تشفير بعض رسائل واتساب الواردة";
      case "INBOUND_WORKER_STOPPED":
      case "INBOUND_DELIVERY_ERROR":
        return "خدمة استقبال رسائل واتساب فيها عطل";
      default:
        return "حادثة موثوقية في اتصال واتساب";
    }
  }
  return "حادثة موثوقية";
}

function ageLabelAr(ageMs: number): string {
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 60) return `منذ ${Math.max(1, minutes)} دقيقة`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `منذ ${hours} ساعة`;
  const days = Math.floor(hours / 24);
  return `منذ ${days} يوم`;
}

export function disconnectAlertCopy(params: {
  audience: "CUSTOMER" | "ADMIN";
  stage: AlertStage;
  kind: string;
  detailCode: string | null;
  businessName: string;
  detectedAtMs: number;
  nowMs: number;
  appUrl: string;
}): { subject: string; textBody: string } {
  const label = incidentLabelAr(params.kind, params.detailCode);
  const age = ageLabelAr(Math.max(0, params.nowMs - params.detectedAtMs));
  const detected = new Date(params.detectedAtMs).toISOString().slice(0, 16).replace("T", " ");

  if (params.stage === "RECOVERED") {
    return {
      subject: `رجع اتصال واتساب — ${params.businessName}`,
      textBody:
        `اتصال واتساب الخاص بـ«${params.businessName}» رجع يشتغل.\n` +
        `الحادثة كانت: ${label} (بدأت ${detected} UTC).\n` +
        `راجع المحادثات من هنا: ${params.appUrl}\n` +
        `لو في رسائل وصلت أثناء الفصل، راجعها يدويًا من واتساب الموبايل.`,
    };
  }

  const escalationNote =
    params.stage === "INITIAL"
      ? ""
      : params.stage === "ESCALATION_1H"
        ? "تنبيه تصعيد: المشكلة مستمرة من ساعة.\n"
        : params.stage === "ESCALATION_24H"
          ? "تنبيه تصعيد: المشكلة مستمرة من يوم كامل.\n"
          : "تنبيه تصعيد أخير: المشكلة مستمرة من 3 أيام، ومش هنبعت تنبيهات تانية عن نفس الحادثة.\n";

  if (params.audience === "ADMIN") {
    return {
      subject: `[DRVO] ${label} — ${params.businessName} (${age})`,
      textBody:
        `${escalationNote}حادثة مفتوحة لعميل «${params.businessName}»: ${label}.\n` +
        `بدأت ${detected} UTC (${age}) ولسه مفتوحة؛ الرد التلقائي للعميل متأثر.\n` +
        `راجع حالة واتساب في لوحة الأدمن: ${params.appUrl}`,
    };
  }

  return {
    subject: `تنبيه: ${label} — ${params.businessName}`,
    textBody:
      `${escalationNote}${label} في مساحة «${params.businessName}» (${age}، بدأت ${detected} UTC).\n` +
      `طول ما الاتصال مفصول، الرسائل الجديدة مش هتوصل للتطبيق والرد التلقائي متوقف.\n` +
      `خطوة الإصلاح: افتح صفحة واتساب وأعد الربط بمسح QR أو كود برقم الهاتف: ${params.appUrl}\n` +
      `لو الفصل بيتكرر أو الربط مش بيكمل، تواصل مع الدعم الفني.`,
  };
}
