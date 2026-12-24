import type { IncidentView } from "@/modules/channels/incident-view";
import type { DerivedConnectionStatus } from "@/modules/channels/connection-status";
import {
  compatibilityLabelAr,
  connectionStatusLabelAr,
  formatCairoDateTime,
  formatDurationAr,
  incidentIssueLabel,
} from "@/components/admin/whatsapp-admin-labels";

type LiveCrypto = {
  status: string;
  plaintextInboundCount: number;
  decryptFailureCount: number;
  messageAbsentFromNodeCount: number;
  lastPlaintextInboundAt: string | null;
  lastDecryptFailureAt: string | null;
};

export type AdminWhatsAppRow = {
  channelConnectionId: string;
  businessId: string;
  businessName: string | null;
  displayName: string | null;
  maskedPhone: string | null;
  externalAccountKey: string | null;
  dbStatus: string;
  isActive: boolean;
  runtimeEngine: string;
  compatibilityStatus: string | null;
  connectionStatus: DerivedConnectionStatus;
  compatibilityReason: string | null;
  compatibilityUpdatedAt: string | null;
  recommendedRuntimeEngine: string | null;
  live: {
    state: string | null;
    ready: boolean;
    incidents?: IncidentView | null;
    cryptoHealth: LiveCrypto | null;
    compatibilityStatus: string | null;
    recommendedRuntimeEngine: string | null;
  } | null;
};

export function AdminWhatsAppDiagnostics({
  rows,
}: {
  rows: AdminWhatsAppRow[];
}) {
  if (rows.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-border p-5 text-center text-sm text-muted-foreground">لا توجد اتصالات واتساب مسجلة.</p>
    );
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="min-w-full text-start text-sm">
        <thead className="bg-card text-foreground/85">
          <tr>
            <th className="px-3 py-2 font-medium">النشاط</th>
            <th className="px-3 py-2 font-medium">الحساب</th>
            <th className="px-3 py-2 font-medium">محرك التشغيل</th>
            <th className="px-3 py-2 font-medium">الحالة الموحدة والتوافق</th>
            <th className="px-3 py-2 font-medium">التفاصيل التقنية</th>
            <th className="px-3 py-2 font-medium">الحوادث</th>
            <th className="px-3 py-2 font-medium">المحرك المقترح</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const crypto = row.live?.cryptoHealth;
            const incidents = row.live?.incidents;
            return (
              <tr
                key={row.channelConnectionId}
                className="border-t border-border align-top"
              >
                <td className="px-3 py-3">
                  <div className="font-medium text-foreground">
                    {row.businessName || "—"}
                  </div>
                  <div className="font-mono text-xs text-muted-foreground">
                    {row.businessId.slice(0, 8)}…
                  </div>
                </td>
                <td className="px-3 py-3">
                  <div>{row.displayName || "WhatsApp"}</div>
                  <div className="text-muted-foreground" dir="ltr">
                    {row.maskedPhone || "—"}
                  </div>
                  <div className="font-mono text-xs text-muted-foreground">
                    {row.externalAccountKey || "—"}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    المسجل: {connectionStatusLabelAr(row.dbStatus)}
                    <span className="font-mono" dir="ltr"> ({row.dbStatus})</span>
                    {row.live
                      ? ` · الحي: ${connectionStatusLabelAr(row.live.state)}${row.live.ready ? " · جاهز للرد" : ""}`
                      : " · الحي: غير متاح"}
                  </div>
                </td>
                <td className="px-3 py-3 font-mono text-xs">
                  {row.runtimeEngine}
                </td>
                <td className="min-w-64 px-3 py-3">
                  <div className="font-medium" dir="rtl">{row.connectionStatus.headlineAr}</div>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground" dir="rtl">
                    {row.connectionStatus.reasonAr}
                  </p>
                  {row.connectionStatus.fixStepAr ? (
                    <p className="mt-1 text-xs font-semibold leading-5" dir="rtl">
                      خطوة الإصلاح: {row.connectionStatus.fixStepAr}
                    </p>
                  ) : null}
                  <div className="mt-2 text-xs text-muted-foreground">
                    التوافق: {compatibilityLabelAr(row.compatibilityStatus, "غير معروف")}
                    <span className="font-mono" dir="ltr"> ({row.compatibilityStatus || "—"})</span>
                    {row.compatibilityReason ? (
                      <span className="font-mono" dir="ltr"> · {row.compatibilityReason}</span>
                    ) : null}
                    {row.compatibilityUpdatedAt
                      ? ` · آخر تقييم: ${formatCairoDateTime(row.compatibilityUpdatedAt)}`
                      : ""}
                  </div>
                  <div className="mt-1 text-[11px] text-muted-foreground">
                    <span className="font-mono" dir="ltr">{row.connectionStatus.level}</span>
                    {row.connectionStatus.checkedAt
                      ? ` · آخر فحص حي: ${formatCairoDateTime(row.connectionStatus.checkedAt)}`
                      : " · لا يوجد فحص حي"}
                  </div>
                </td>
                <td className="px-3 py-3 text-xs text-foreground/85">
                  {crypto ? (
                    <ul className="space-y-0.5">
                      <li>رسائل واردة مقروءة: {crypto.plaintextInboundCount}</li>
                      <li>فشل فك التشفير: {crypto.decryptFailureCount}</li>
                      <li>
                        رسائل غائبة عن العقدة: {crypto.messageAbsentFromNodeCount}
                      </li>
                      <li>
                        آخر قراءة ناجحة: {formatCairoDateTime(crypto.lastPlaintextInboundAt)}
                      </li>
                      <li>
                        آخر فشل تشفير: {formatCairoDateTime(crypto.lastDecryptFailureAt)}
                      </li>
                      <li>حالة التشفير: <span className="font-mono" dir="ltr">{crypto.status}</span></li>
                    </ul>
                  ) : (
                    <span className="text-muted-foreground">لا توجد بيانات تشفير حية</span>
                  )}
                </td>
                <td className="min-w-56 px-3 py-3 text-xs">
                  {!incidents ? <span className="text-muted-foreground">المراقبة غير متاحة حاليًا</span> : <>
                    <p className={incidents.stale || incidents.active.length ? "font-bold text-warning" : "text-muted-foreground"}>
                      {incidents.stale ? "عينة قديمة — حدّث الصفحة" : incidents.active.length ? String(incidents.active.length) + " حادثة نشطة" : "لا توجد حادثة نشطة ملحوظة"}
                    </p>
                    <p className="mt-1 text-muted-foreground">آخر عينة: {formatCairoDateTime(incidents.lastSampleAt)}</p>
                    {incidents.persistence !== "OK" ? <p className="mt-1 text-warning">تخزين سجل الحوادث: <span className="font-mono" dir="ltr">{incidents.persistence}</span></p> : null}
                    {incidents.active.map((i, index) => <div key={i.issue + index} className="mt-2 text-warning">{incidentIssueLabel(i.issue)} <span className="font-mono text-[11px]" dir="ltr">({i.issue})</span> · منذ {formatDurationAr(i.durationMs)}</div>)}
                    {incidents.recent.length ? <details className="mt-2"><summary>سجل الحوادث الأخيرة ({incidents.recent.length})</summary>
                      {incidents.recent.map((i, index) => <p key={i.startedAt + i.issue + index} className="mt-1">{incidentIssueLabel(i.issue)} <span className="font-mono text-[11px]" dir="ltr">({i.issue})</span> · استمرت {formatDurationAr(i.durationMs)} · انتهت {formatCairoDateTime(i.endedAt)} · {i.outcome === "OBSERVATION_INTERRUPTED" ? "انقطعت المراقبة" : "الحالة لم تعد ملحوظة"}</p>)}
                    </details> : null}
                  </>}
                </td>
                <td className="px-3 py-3 font-mono text-xs">
                  {row.recommendedRuntimeEngine || "—"}
                  <div className="mt-1 text-muted-foreground">إرشادي فقط، بدون تبديل تلقائي</div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
