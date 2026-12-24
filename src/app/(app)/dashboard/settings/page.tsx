import Link from "next/link";
import { redirect } from "next/navigation";

import { BusinessSettingsForm } from "@/components/dashboard/business-settings-form";
import { SettingsAccountSection } from "@/components/dashboard/settings-account-section";
import { SettingsWhatsAppConnection } from "@/components/dashboard/settings-whatsapp-connection";
import { getMembership } from "@/modules/businesses/repository";
import { SettingsWhatsAppLabels } from "@/components/dashboard/settings-whatsapp-labels";
import { WorkspaceSnapshotSettings } from "@/components/dashboard/workspace-snapshot-settings";
import { AppIcon } from "@/components/ui/app-icon";
import { AdvancedSection } from "@/components/ui/advanced-section";
import { resolveActiveBusiness } from "@/lib/tenancy/active-business";
import { requireAuthenticatedUser } from "@/lib/tenancy/require-user";
import { getBusinessById } from "@/modules/businesses/service";

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; whatsapp?: string }>;
}) {
  const user = await requireAuthenticatedUser();
  const businessId = await resolveActiveBusiness(user.userId, user.activeBusinessId);
  if (!businessId) redirect("/onboarding");

  const params = await searchParams;
  const account = params.tab === "account";
  const [business, membership] = await Promise.all([account ? null : getBusinessById({ businessId }), getMembership({userId:user.userId,businessId})]);
  const owner = membership?.status==="ACTIVE" && membership.role==="OWNER";

  return (
    <main className="mx-auto w-full max-w-[760px] space-y-9 pb-12" dir="rtl">
      <header className="relative isolate overflow-hidden rounded-[2rem] border border-white/10 bg-[var(--brand-ink)] text-[var(--brand-white)] shadow-[0_30px_80px_rgb(0_0_0/0.45)]">
        {/* Decorative brand still: the copy over it carries the meaning. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/employee-first-day.jpg" alt="" aria-hidden="true"
          className="absolute inset-0 h-full w-full object-cover object-[18%_center] opacity-50" />
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-l from-[var(--brand-ink)] via-[var(--brand-ink)]/84 to-[var(--brand-ink)]/30" />
        <div className="relative px-6 py-9 sm:px-9 sm:py-11">
          <p className="inline-flex items-center gap-2 rounded-full border border-[var(--brand-signal)]/35 bg-white/[0.06] px-3 py-1 text-xs font-black text-[var(--brand-signal)] backdrop-blur">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--brand-signal)] shadow-[0_0_12px_var(--brand-signal)]" />
            نشاطك وحسابك
          </p>
          <h1 className="mt-4 font-display text-4xl font-black leading-[1.18] sm:text-6xl">الإعدادات</h1>
          <p className="mt-3 max-w-lg text-sm leading-7 text-white/70">بيانات نشاطك وحسابك في مكان واحد.</p>
        </div>
      </header>
      <nav aria-label="أقسام الإعدادات" className="flex w-fit max-w-full flex-wrap gap-1 rounded-full border border-border/60 bg-card/50 p-1.5 backdrop-blur-xl">
        <Link href="/dashboard/settings" aria-current={!account ? "page" : undefined}
          className={"relative min-h-11 rounded-full px-5 py-3 text-[15px] transition " +
            (!account ? "bg-primary font-black text-primary-foreground shadow-[0_0_20px_color-mix(in_srgb,var(--primary)_35%,transparent)]" : "font-semibold text-muted-foreground hover:text-foreground")}>
          النشاط
        </Link>
        <Link href="/dashboard/settings?tab=account" aria-current={account ? "page" : undefined}
          className={"relative min-h-11 rounded-full px-5 py-3 text-[15px] transition " +
            (account ? "bg-primary font-black text-primary-foreground shadow-[0_0_20px_color-mix(in_srgb,var(--primary)_35%,transparent)]" : "font-semibold text-muted-foreground hover:text-foreground")}>
          حسابي
        </Link>
        {owner&&<Link href="/dashboard/settings/privacy" className="min-h-11 rounded-full px-5 py-3 text-[15px] font-semibold text-muted-foreground transition hover:bg-surface/60 hover:text-foreground">الخصوصية</Link>}
      </nav>

      {account ? (
        <SettingsAccountSection />
      ) : (
        <>
          <SettingsWhatsAppConnection openInitially={params.whatsapp === "1"} />
          {owner&&<Link href="/dashboard/settings/privacy" className="group flex items-center justify-between gap-4 rounded-[1.75rem] border border-border/50 bg-surface/35 p-6 backdrop-blur-xl transition hover:border-primary/40"><span><span className="drvo-section-title block">مركز الخصوصية</span><span className="mt-1.5 block text-[13px] leading-6 text-muted-foreground">تحكم في استيراد المحادثات والأرقام الشخصية ونطاق الموظف الذكي.</span></span><AppIcon name="arrow-left" className="h-5 w-5 shrink-0 text-primary transition-transform group-hover:-translate-x-0.5" /></Link>}
          <SettingsWhatsAppLabels />
          {business ? <BusinessSettingsForm key={business.businessId} business={business} /> : null}
          {owner && (
            <AdvancedSection warning="تنزيل أو استيراد نسخة بيانات النشاط (JSON) للمطور أو الدعم. الاستيراد ممكن يستبدل بيانات حالية — ما تستخدموش إلا لو متأكد وعندك نسخة احتياطية.">
              <WorkspaceSnapshotSettings />
            </AdvancedSection>
          )}
          <div className="flex flex-wrap gap-x-6 gap-y-2 rounded-[1.5rem] border border-border/50 bg-card/40 px-6 py-5 text-sm font-bold text-muted-foreground backdrop-blur-xl">
            <Link href="/dashboard/billing" className="hover:text-primary">الاشتراك والاستخدام <AppIcon name="arrow-left" className="inline h-3.5 w-3.5" /></Link>
            <Link href="/dashboard/integrations" className="hover:text-primary">التكاملات <AppIcon name="arrow-left" className="inline h-3.5 w-3.5" /></Link>
            <Link href="/dashboard/reliability" className="hover:text-primary">تشخيص أداء البوت <AppIcon name="arrow-left" className="inline h-3.5 w-3.5" /></Link>
          </div>
        </>
      )}
    </main>
  );
}
