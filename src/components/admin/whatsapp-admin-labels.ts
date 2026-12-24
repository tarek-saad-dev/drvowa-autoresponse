/**
 * Display-only Arabic labels + Cairo time for the admin WhatsApp page.
 * Nothing here derives or changes connection/incident state; raw codes are
 * still shown next to the Arabic label for support/debugging.
 */

export const INCIDENT_ISSUE_LABELS: Record<string, string> = {
  SOCKET_REVIEW: "انقطاع الاتصال قيد المراجعة",
  SOCKET_RECONNECTING: "إعادة الاتصال جارية",
  PEER_CRYPTO: "مشكلة تشفير مع الطرف الآخر",
  PEER_CRYPTO_UNRESOLVED: "مشكلة تشفير لم تُحل بعد",
  INBOUND_WORKER_STOPPED: "عامل استقبال الرسائل متوقف",
  INBOUND_DELIVERY_ERROR: "خطأ في تسليم الرسائل الواردة",
};

export function incidentIssueLabel(code: string | null | undefined): string {
  if (!code) return "حادثة بدون رمز تفصيلي";
  return INCIDENT_ISSUE_LABELS[code] ?? "حادثة تقنية";
}

export const COMPATIBILITY_LABELS: Record<string, string> = {
  HEALTHY: "سليم",
  SUSPECT: "يحتاج مراجعة",
  DEGRADED_CRYPTO: "تشفير غير متوافق",
  UNKNOWN: "غير معروف",
};

export function compatibilityLabelAr(
  status: string | null | undefined,
  fallback: string,
): string {
  return (status && COMPATIBILITY_LABELS[status]) || fallback;
}

export const CONNECTION_STATUS_LABELS: Record<string, string> = {
  ACTIVE: "نشط",
  PENDING: "في انتظار الربط",
  ERROR: "خطأ",
  DISCONNECTED: "مفصول",
  INACTIVE: "غير مفعّل",
  READY: "جاهز",
  CONNECTING: "جارٍ الاتصال",
  QR_PENDING: "بانتظار مسح QR",
  LOGGED_OUT: "تم تسجيل الخروج",
};

export function connectionStatusLabelAr(
  status: string | null | undefined,
): string {
  if (!status) return "غير متاح";
  return CONNECTION_STATUS_LABELS[status] ?? status;
}

const cairoDateTime = new Intl.DateTimeFormat("ar-EG", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Africa/Cairo",
});

/** ISO/Date (UTC instants) rendered in Cairo time with an explicit suffix. */
export function formatCairoDateTime(
  value: string | Date | null | undefined,
): string {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return cairoDateTime.format(date) + " بتوقيت القاهرة";
}

/** Human Arabic duration instead of raw seconds (e.g. 8.6 days). */
export function formatDurationAr(durationMs: number): string {
  const seconds = Math.max(0, Math.floor(durationMs / 1000));
  if (seconds < 60) return `${seconds} ثانية`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} دقيقة`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const restMinutes = minutes % 60;
    return restMinutes ? `${hours} ساعة و${restMinutes} دقيقة` : `${hours} ساعة`;
  }
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? `${days} يوم و${restHours} ساعة` : `${days} يوم`;
}
