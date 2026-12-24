import { redirect } from "next/navigation";

import { IntegrationManager } from "@/components/dashboard/integration-manager";
import { AdvancedSection } from "@/components/ui/advanced-section";
import { SignupOtpKeyPanel } from "@/components/dashboard/signup-otp-key-panel";
import { requireBusinessMembership } from "@/lib/tenancy/require-membership";
import { PLATFORM_SIGNUP_OTP_TYPE } from "@/modules/integrations/otp-scope";
import { resolveActiveBusiness } from "@/lib/tenancy/active-business";
import { requireAuthenticatedUser } from "@/lib/tenancy/require-user";
import { listIntegrations } from "@/modules/integrations/service";

export default async function IntegrationsPage() {
  const user = await requireAuthenticatedUser();
  const businessId = await resolveActiveBusiness(
    user.userId,
    user.activeBusinessId,
  );
  if (!businessId) redirect("/onboarding");

  const integrations = await listIntegrations({ businessId });
  const drvoErp = integrations.find((item) => item.type === "DRVO_ERP") ?? null;
  const membership=await requireBusinessMembership(user.userId,businessId);
  const otp=integrations.find(item=>item.type===PLATFORM_SIGNUP_OTP_TYPE);
  const canManageOtp=membership.role==="OWNER"||membership.role==="ADMIN";

  return (
    <div className="space-y-6">
      <header className="relative isolate overflow-hidden rounded-[2rem] border border-white/10 bg-[var(--brand-ink)] text-[var(--brand-white)] shadow-[0_30px_80px_rgb(0_0_0/0.45)]">
        <div aria-hidden="true" className="absolute -top-24 start-1/3 h-64 w-64 rounded-full bg-[var(--brand-signal)]/10 blur-3xl" />
        <div className="relative px-6 py-9 sm:px-9 sm:py-11">
          <p className="inline-flex items-center gap-2 rounded-full border border-[var(--brand-signal)]/35 bg-white/[0.06] px-3 py-1 text-xs font-black text-[var(--brand-signal)] backdrop-blur">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--brand-signal)] shadow-[0_0_12px_var(--brand-signal)]" />
            التكاملات
          </p>
          <h1 className="mt-4 font-display text-4xl font-black leading-[1.18] sm:text-6xl">اربط سيستم نشاطك بدرڤو</h1>
          <p className="mt-3 max-w-lg text-sm leading-7 text-white/70">لو عندك سيستم إدارة (كاشير/حجوزات)، الربط بيخلي الموظف الذكي يقرأ بيانات حية ويبعت رسائل واتساب تلقائيًا. الطريقة الآمنة هي كود الربط السريع تحت.</p>
        </div>
      </header>

      {canManageOtp&&(
        <AdvancedSection warning="مفتاح رمز التحقق للمطور اللي بيربط موقعك أو تطبيقك. تدويره أو إلغاؤه ممكن يوقف تسجيل عملاء جدد من عندك.">
          <SignupOtpKeyPanel key={businessId} businessId={businessId} initialActive={otp?.status==="ACTIVE"&&!!otp.inboundApiKeyHash}/>
        </AdvancedSection>
      )}
      <IntegrationManager
        initialIntegration={
          drvoErp
            ? {
                integrationId: drvoErp.integrationId,
                type: drvoErp.type,
                status: drvoErp.status,
                externalReference: drvoErp.externalReference,
                baseUrl: drvoErp.baseUrl,
                capabilitiesJson: drvoErp.capabilitiesJson,
                lastHealthAtUtc: drvoErp.lastHealthAtUtc,
                lastHealthStatus: drvoErp.lastHealthStatus,
              }
            : null
        }
      />
    </div>
  );
}
