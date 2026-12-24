import { requirePlatformAdmin } from "@/modules/platform-admin/service";
import * as channelRepo from "@/modules/channels/repository";
import { deriveConnectionStatus } from "@/modules/channels/connection-status";
import {
  getAccountStatus,
  WhatsAppRuntimeError,
} from "@/modules/channels/runtime-client";
import { AdminWhatsAppDiagnostics } from "@/components/admin/admin-whatsapp-diagnostics";
import { buildIncidentView, type IncidentView } from "@/modules/channels/incident-view";
import { listOpenWhatsAppAdminAlerts } from "@/modules/reliability/whatsapp-alert-service";
import { incidentLabelAr } from "@/modules/reliability/whatsapp-disconnect-alert-policy";
import { formatCairoDateTime } from "@/components/admin/whatsapp-admin-labels";

export const dynamic = "force-dynamic";

export default async function AdminWhatsAppPage() {
  await requirePlatformAdmin();

  const [connections, alerts] = await Promise.all([
    channelRepo.listAllWhatsAppConnections(),
    listOpenWhatsAppAdminAlerts(),
  ]);

  const rows = await Promise.all(
    connections.map(async (c) => {
      let live: {
        state: string | null;
        ready: boolean;
        incidents: IncidentView | null;
        cryptoHealth: {
          status: string;
          plaintextInboundCount: number;
          decryptFailureCount: number;
          messageAbsentFromNodeCount: number;
          lastPlaintextInboundAt: string | null;
          lastDecryptFailureAt: string | null;
        } | null;
        compatibilityStatus: string | null;
        recommendedRuntimeEngine: string | null;
      } | null = null;

      if (c.externalAccountKey) {
        try {
          const status = await getAccountStatus(c.externalAccountKey);
          const ch = status.cryptoHealth;
          live = {
            state: status.state ?? null,
            ready: Boolean(status.ready),
            incidents: buildIncidentView(status.incidentMonitor),
            cryptoHealth: ch
              ? {
                  status: String(ch.status || ch.cryptoHealth || "UNKNOWN"),
                  plaintextInboundCount: Number(ch.plaintextInboundCount) || 0,
                  decryptFailureCount: Number(ch.decryptFailureCount) || 0,
                  messageAbsentFromNodeCount:
                    Number(ch.messageAbsentFromNodeCount) || 0,
                  lastPlaintextInboundAt: ch.lastPlaintextInboundAt ?? null,
                  lastDecryptFailureAt: ch.lastDecryptFailureAt ?? null,
                }
              : null,
            compatibilityStatus: status.compatibilityStatus ?? null,
            recommendedRuntimeEngine: status.recommendedRuntimeEngine ?? null,
          };
        } catch (error) {
          if (!(error instanceof WhatsAppRuntimeError)) {
            throw error;
          }
          live = null;
        }
      }

      const status =
        (live?.compatibilityStatus as typeof c.compatibilityStatus) ||
        c.compatibilityStatus;

      // One derived status for the row: live probe wins over DB status,
      // compatibility is decryption evidence only. Raw signals stay
      // available as technical detail in the diagnostics table.
      const connectionStatus = deriveConnectionStatus({
        dbStatus: c.status,
        isActive: c.isActive,
        liveState: live?.state ?? null,
        liveReady: live?.ready ?? null,
        liveProbe: live ? "ok" : c.externalAccountKey ? "failed" : "not_attempted",
        compatibilityStatus: status,
        compatibilityUpdatedAt: c.compatibilityUpdatedAt
          ? c.compatibilityUpdatedAt.toISOString()
          : null,
        openIncidentCodes:
          live?.incidents && !live.incidents.stale
            ? live.incidents.active.map((i) => i.issue)
            : [],
        checkedAt: live ? new Date().toISOString() : null,
      });

      return {
        channelConnectionId: c.channelConnectionId,
        businessId: c.businessId,
        businessName: c.businessName ?? null,
        displayName: c.displayName,
        maskedPhone: c.maskedPhone,
        externalAccountKey: c.externalAccountKey,
        dbStatus: c.status,
        isActive: c.isActive,
        runtimeEngine: c.runtimeEngine,
        compatibilityStatus: status,
        connectionStatus,
        compatibilityReason: c.compatibilityReason,
        compatibilityUpdatedAt: c.compatibilityUpdatedAt
          ? c.compatibilityUpdatedAt.toISOString()
          : null,
        recommendedRuntimeEngine:
          live?.recommendedRuntimeEngine || c.recommendedRuntimeEngine,
        live,
      };
    }),
  );

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold">موثوقية واتساب والتوافق</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          تشخيص حي لعامل واتساب والحوادث الأخيرة، وكل الأوقات بتوقيت القاهرة.
          حدّث الصفحة لأحدث عينة؛ لا يوجد تبديل تلقائي لمحرك التشغيل.
        </p>
      </div>
      <section className="rounded-lg border border-border p-4">
        <h3 className="font-semibold">تنبيهات الأعطال المفتوحة</h3>
        <p className="mt-1 text-xs text-muted-foreground">آخر 100 تنبيه مسجل في قاعدة البيانات؛ التنبيه القديم يحتاج إعادة تحقق ولا يعني أن العطل مستمر مؤكدًا.</p>
        {!alerts.length ? <p className="mt-3 text-sm text-muted-foreground">لا توجد تنبيهات مفتوحة مسجلة.</p> :
          <div className="mt-3 divide-y divide-border">{alerts.map(a => <div key={a.IncidentID} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
            <div><p className="font-bold">{a.BusinessName ?? "—"}</p><p className="text-xs text-warning">{incidentLabelAr(a.IncidentKind, a.DetailCode)}</p><p className="font-mono text-[11px] text-muted-foreground" dir="ltr">{a.IncidentKind}{a.DetailCode ? ` · ${a.DetailCode}` : ""}</p></div>
            <div className="text-xs text-muted-foreground"><p>اكتُشف: {formatCairoDateTime(a.DetectedAtUtc)}</p><p>آخر ظهور: {formatCairoDateTime(a.LastSeenAtUtc)}</p>{a.Stale ? <p className="text-warning">قديم — يحتاج إعادة تحقق</p> : null}</div>
          </div>)}</div>}
      </section>
      <AdminWhatsAppDiagnostics rows={rows} />
    </div>
  );
}
