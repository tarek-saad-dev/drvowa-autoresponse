/**
 * Single source of truth for "what is the WhatsApp connection state?".
 *
 * Before this module, customer and admin surfaces each combined three
 * independent signals on their own — the durable DB status
 * (ACTIVE/ERROR/DISCONNECTED…), the live runtime socket state
 * (READY/DISCONNECTED/LOGGED_OUT…) and the crypto-compatibility
 * classification (HEALTHY/SUSPECT/DEGRADED_CRYPTO/UNKNOWN) — which produced
 * contradictory screens such as "Healthy" next to "ERROR", or a bare
 * "Unknown" with no explanation.
 *
 * Precedence rules (the whole point of this module):
 * 1. A successful live probe is authoritative for connectivity. A stale DB
 *    ERROR never overrides a live READY socket, and a historical HEALTHY
 *    compatibility never overrides a live disconnected/logged-out socket.
 * 2. Compatibility is evidence about *message decryption quality*, not
 *    about whether the socket is connected. UNKNOWN compatibility on a
 *    connected socket means "no inbound evidence yet" — it is explained,
 *    never presented as an error or as a bare "Unknown".
 * 3. A failed live probe means the state is genuinely unknown: we say so,
 *    show the last recorded state with its time, and never claim the
 *    session is either working or disconnected.
 *
 * Pure function: no I/O, fully unit-tested. Every surface (customer
 * WhatsApp panel, overview strip, admin diagnostics) renders this result
 * instead of re-deriving its own combination.
 */

export type ConnectionStatusLevel =
  | "CONNECTED"
  | "CONNECTED_UNVERIFIED"
  | "DEGRADED"
  | "CONNECTING"
  | "ACTION_REQUIRED"
  | "DISCONNECTED"
  | "NOT_CONNECTED"
  | "UNKNOWN";

export type DerivedConnectionStatus = {
  level: ConnectionStatusLevel;
  /** One Arabic headline — the only status label a surface should show. */
  headlineAr: string;
  /** Why we believe this, in Arabic, naming the evidence used. */
  reasonAr: string;
  /** The single next step for the reader, or null when nothing is needed. */
  fixStepAr: string | null;
  tone: "success" | "warning" | "danger" | "neutral";
  /** True only when the live socket can currently send. */
  canSend: boolean;
  /** When the live probe ran (ISO), or null when there was no probe. */
  checkedAt: string | null;
  /** When the current condition began, when known (ISO). */
  sinceAt: string | null;
  /** Raw signals, for admin/technical display only — never as a headline. */
  technical: {
    dbStatus: string | null;
    liveState: string | null;
    compatibilityStatus: string | null;
  };
};

export type ConnectionStatusInput = {
  /** Durable TblChannelConnection.Status, or null when no connection row. */
  dbStatus?: string | null;
  isActive?: boolean | null;
  /** Live runtime socket state; null when no live sample exists. */
  liveState?: string | null;
  liveReady?: boolean | null;
  /**
   * ok: probe succeeded and liveState is current.
   * failed: probe was attempted and errored (state truly unknown).
   * not_attempted: no probe (e.g. no account key yet).
   */
  liveProbe: "ok" | "failed" | "not_attempted";
  /** Runtime feature disabled server-side (not the customer's fault). */
  runtimeDisabled?: boolean;
  compatibilityStatus?: string | null;
  compatibilityUpdatedAt?: string | null;
  inboundHealth?: "healthy" | "degraded" | "unknown" | null;
  reliabilityIssue?: "crypto" | "unresolved" | "reconnecting" | "review" | null;
  reliabilityEvidence?: string | null;
  openIncidentCodes?: string[];
  lastConnectedAt?: string | null;
  lastDisconnectAt?: string | null;
  checkedAt?: string | null;
};

function dbStatusAr(dbStatus: string | null | undefined): string {
  switch (dbStatus) {
    case "ACTIVE":
      return "كان مسجلًا كمتصل";
    case "ERROR":
      return "كان مسجلًا كخطأ";
    case "DISCONNECTED":
      return "كان مسجلًا كمفصول";
    case "PENDING":
      return "كان الربط غير مكتمل";
    case "INACTIVE":
      return "كان متوقفًا إداريًا";
    default:
      return "لا توجد حالة مسجلة";
  }
}

export function deriveConnectionStatus(
  input: ConnectionStatusInput,
): DerivedConnectionStatus {
  const technical = {
    dbStatus: input.dbStatus ?? null,
    liveState: input.liveState ?? null,
    compatibilityStatus: input.compatibilityStatus ?? null,
  };
  const base = {
    checkedAt: input.checkedAt ?? null,
    technical,
  };

  if (input.runtimeDisabled) {
    return {
      ...base,
      level: "UNKNOWN",
      headlineAr: "ربط واتساب غير متاح مؤقتًا من عندنا",
      reasonAr:
        "خدمة الربط متوقفة على السيرفر حاليًا، فمش قادرين نؤكد حالة الجلسة. ده مش عطل في رقمك ولا في موبايلك، وبيانات مساحتك محفوظة.",
      fixStepAr: "استنى شوية وجرّب تاني، ولو استمرت كلم الدعم الفني.",
      tone: "warning",
      canSend: false,
      sinceAt: null,
    };
  }

  // No connection row / never paired.
  if (!input.dbStatus && input.liveProbe === "not_attempted") {
    return {
      ...base,
      level: "NOT_CONNECTED",
      headlineAr: "واتساب غير مربوط",
      reasonAr: "لم يتم ربط رقم واتساب بعد لهذه المساحة.",
      fixStepAr: "ابدأ الربط بمسح رمز QR أو كود الربط برقم الهاتف.",
      tone: "neutral",
      canSend: false,
      sinceAt: null,
    };
  }

  // Probe failed: genuinely unknown. Never resurrect a stale Healthy/ERROR.
  if (input.liveProbe === "failed") {
    const compatNote =
      input.compatibilityStatus === "HEALTHY"
        ? " آخر تقييم لجودة استقبال الرسائل كان سليمًا، لكنه تقييم قديم ومش دليل إن الجلسة شغالة دلوقتي."
        : input.compatibilityStatus === "UNKNOWN" || !input.compatibilityStatus
          ? " ومفيش تقييم حديث لجودة استقبال الرسائل نقدر نعتمد عليه."
          : "";
    return {
      ...base,
      level: "UNKNOWN",
      headlineAr: "مش قادرين نؤكد حالة واتساب دلوقتي",
      reasonAr: `فحص الاتصال الحي فشل، فالحالة الحقيقية غير معروفة — ده مش معناه إن الرقم مفصول ولا إنه شغال. آخر حالة مسجلة عندنا: ${dbStatusAr(input.dbStatus)}.${compatNote}`,
      fixStepAr:
        "حدّث الصفحة بعد دقيقة. لو الرسالة دي فضلت ظاهرة، تواصل مع الدعم الفني قبل ما تفصل الرقم أو تعيد الربط.",
      tone: "warning",
      canSend: false,
      sinceAt: null,
    };
  }

  if (input.liveProbe === "not_attempted") {
    // A row exists but there is nothing live to probe (no account key yet,
    // or an admin list entry without a runtime account).
    if (input.dbStatus === "PENDING" || input.dbStatus === "DISCONNECTED") {
      return {
        ...base,
        level: "NOT_CONNECTED",
        headlineAr: "واتساب غير مربوط",
        reasonAr:
          input.dbStatus === "PENDING"
            ? "بدأ الربط لكنه لم يكتمل، فلا توجد جلسة واتساب نشطة."
            : "لا توجد جلسة واتساب نشطة مرتبطة بهذه المساحة حاليًا.",
        fixStepAr: "ابدأ الربط بمسح رمز QR أو كود الربط برقم الهاتف.",
        tone: "neutral",
        canSend: false,
        sinceAt: null,
      };
    }
    return {
      ...base,
      level: "UNKNOWN",
      headlineAr: "حالة واتساب غير مؤكدة",
      reasonAr: `مفيش فحص حي متاح دلوقتي. آخر حالة مسجلة عندنا: ${dbStatusAr(input.dbStatus)}، وهي مش تأكيد للحالة الحالية.`,
      fixStepAr: "افتح صفحة واتساب لعمل فحص حي، أو تواصل مع الدعم لو استمرت.",
      tone: "warning",
      canSend: false,
      sinceAt: null,
    };
  }

  const live = (input.liveState ?? "").toUpperCase();
  const ready = live === "READY" && input.liveReady !== false;
  const incidents = input.openIncidentCodes ?? [];

  if (ready) {
    const staleErrorNote =
      input.dbStatus === "ERROR"
        ? " سجل الخطأ القديم في قاعدة البيانات تم تجاوزه بنتيجة الفحص الحي."
        : "";
    const cryptoDegraded =
      input.compatibilityStatus === "DEGRADED_CRYPTO" ||
      input.reliabilityIssue === "crypto";
    if (input.inboundHealth === "degraded" || cryptoDegraded) {
      return {
        ...base,
        level: "DEGRADED",
        headlineAr: "واتساب متصل، لكن استقبال الرسائل فيه مشكلة",
        reasonAr: cryptoDegraded
          ? `الجلسة متصلة، لكن رصدنا إخفاقات متكررة في فك تشفير رسائل واردة، فبعض الرسائل ممكن ما توصلش للتطبيق.${staleErrorNote}`
          : `الجلسة متصلة، لكن خدمة توصيل الرسائل الواردة للتطبيق مش شغالة بشكل طبيعي، فوصول الرسائل الجديدة مش مضمون حسب آخر فحص.${staleErrorNote}`,
        fixStepAr:
          "ابعت رسالة اختبار من رقم تاني واتأكد إنها ظهرت في المحادثات. لو ما ظهرتش، بلّغ الدعم الفني — ما تفصلش الرقم ولا تعيد الربط.",
        tone: "warning",
        canSend: true,
        sinceAt: input.lastConnectedAt ?? null,
      };
    }
    if (input.reliabilityIssue === "review" || incidents.includes("SOCKET_REVIEW")) {
      return {
        ...base,
        level: "DEGRADED",
        headlineAr: "واتساب متصل، لكن الاتصال محتاج مراجعة",
        reasonAr: `الجلسة متصلة حاليًا، لكن إعادة الاتصال التلقائية توقفت قبل كده ورصدنا حادثة مفتوحة محتاجة مراجعة، فالاتصال ممكن يقطع تاني.${staleErrorNote}`,
        fixStepAr: "راقب الرسائل الواردة، ولو الاتصال قطع أعد الربط من صفحة واتساب أو كلم الدعم.",
        tone: "warning",
        canSend: true,
        sinceAt: input.lastConnectedAt ?? null,
      };
    }
    const unverified =
      !input.compatibilityStatus ||
      input.compatibilityStatus === "UNKNOWN" ||
      input.compatibilityStatus === "SUSPECT" ||
      input.inboundHealth === "unknown" ||
      input.inboundHealth == null ||
      input.reliabilityEvidence === "unverified" ||
      input.reliabilityEvidence === "unknown" ||
      input.reliabilityIssue === "unresolved";
    if (unverified) {
      return {
        ...base,
        level: "CONNECTED_UNVERIFIED",
        headlineAr: "واتساب متصل — لسه بنتحقق من استقبال الرسائل",
        reasonAr:
          input.compatibilityStatus === "SUSPECT"
            ? `الجلسة متصلة، لكن رصدنا إخفاقًا واحدًا في قراءة رسالة واردة ولسه مفيش دليل كافي إن الاستقبال سليم تمامًا.${staleErrorNote}`
            : input.reliabilityIssue === "unresolved"
              ? `الجلسة متصلة والتواصل استأنف، لكن استرجاع بعض الرسائل السابقة لسه غير مؤكد.${staleErrorNote}`
              : `الجلسة متصلة، لكن لسه مفيش رسالة واردة حديثة تثبت إن الاستقبال وفك التشفير شغالين — عشان كده التقييم «غير مؤكد»، وده مش خطأ ولا فصل.${staleErrorNote}`,
        fixStepAr:
          "ابعت رسالة اختبار لرقم البيزنس من موبايل تاني؛ لو ظهرت في المحادثات فالاستقبال سليم، ولو ما ظهرتش كلم الدعم.",
        tone: "neutral",
        canSend: true,
        sinceAt: input.lastConnectedAt ?? null,
      };
    }
    return {
      ...base,
      level: "CONNECTED",
      headlineAr: "واتساب متصل وشغال",
      reasonAr: `الفحص الحي أكد إن الجلسة متصلة، وفي دليل حديث على استقبال الرسائل وقراءتها بشكل سليم.${staleErrorNote}`,
      fixStepAr: null,
      tone: "success",
      canSend: true,
      sinceAt: input.lastConnectedAt ?? null,
    };
  }

  // Live socket is not ready: connectivity wins over any historical
  // compatibility verdict (the old "Healthy but disconnected" screen).
  const healthyHistoryNote =
    input.compatibilityStatus === "HEALTHY"
      ? " جودة استقبال الرسائل كانت سليمة قبل كده، لكن ده تاريخي ومش معناه إن الجلسة متصلة دلوقتي."
      : "";

  switch (live) {
    case "LOGGED_OUT":
    case "QR_REQUIRED":
      return {
        ...base,
        level: "ACTION_REQUIRED",
        headlineAr: "واتساب محتاج إعادة ربط",
        reasonAr: `جلسة واتساب انتهت من الموبايل (اتشال الجهاز المرتبط أو انتهت الجلسة)، فالرسائل مش بتوصل والرد التلقائي متوقف.${healthyHistoryNote}`,
        fixStepAr:
          "من صفحة واتساب امسح رمز QR من موبايل رقم البيزنس (الأجهزة المرتبطة ← ربط جهاز) أو استخدم كود الربط برقم الهاتف.",
        tone: "danger",
        canSend: false,
        sinceAt: input.lastDisconnectAt ?? null,
      };
    case "CONNECTING":
    case "STARTING":
      return {
        ...base,
        level: "CONNECTING",
        headlineAr: "بنحاول نرجّع اتصال واتساب",
        reasonAr: `الجلسة مش متصلة دلوقتي وإعادة الاتصال التلقائية شغالة؛ الإرسال والرد التلقائي متوقفين لحد ما الاتصال يكتمل.${healthyHistoryNote}`,
        fixStepAr:
          "استنى دقيقة وحدّث الحالة. لو فضلت كده أكتر من كام دقيقة، أعد الربط من صفحة واتساب.",
        tone: "warning",
        canSend: false,
        sinceAt: input.lastDisconnectAt ?? null,
      };
    case "NOT_CONNECTED":
    case "STOPPED":
      return {
        ...base,
        level: "NOT_CONNECTED",
        headlineAr: "اتصال واتساب متوقف",
        reasonAr: `الجلسة متوقفة ومفيش اتصال نشط، فالرسائل مش بتوصل والرد التلقائي متوقف.${healthyHistoryNote}`,
        fixStepAr: "ابدأ الربط من صفحة واتساب بمسح رمز QR أو كود الربط.",
        tone: "neutral",
        canSend: false,
        sinceAt: input.lastDisconnectAt ?? null,
      };
    case "DISCONNECTED":
    case "ERROR":
    default: {
      const review = incidents.includes("SOCKET_REVIEW") || input.reliabilityIssue === "review";
      return {
        ...base,
        level: review ? "ACTION_REQUIRED" : "DISCONNECTED",
        headlineAr: review
          ? "واتساب مفصول ومحتاج تدخل"
          : "واتساب مفصول",
        reasonAr: review
          ? `الاتصال انقطع وإعادة الاتصال التلقائية توقفت، فمش هيرجع لوحده؛ الرسائل مش بتوصل والرد التلقائي متوقف.${healthyHistoryNote}`
          : `الفحص الحي أكد إن الجلسة مش متصلة دلوقتي، فالرسائل مش بتوصل والرد التلقائي متوقف.${healthyHistoryNote}`,
        fixStepAr:
          "أعد ربط واتساب من صفحة واتساب (QR أو كود برقم الهاتف). لو الفصل بيتكرر، كلم الدعم الفني.",
        tone: "danger",
        canSend: false,
        sinceAt: input.lastDisconnectAt ?? null,
      };
    }
  }
}
