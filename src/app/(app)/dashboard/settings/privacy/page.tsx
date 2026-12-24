import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/lib/tenancy/require-user";
import { resolveActiveBusiness } from "@/lib/tenancy/active-business";
import { getMembership } from "@/modules/businesses/repository";
import { SettingsPrivacyMode } from "@/components/dashboard/settings-privacy-mode";
import { SettingsPrivateContacts } from "@/components/dashboard/settings-private-contacts";
import { PrivacyRetentionPreference } from "@/components/dashboard/privacy-retention-preference";
import { PrivacyWorkspaceReset } from "@/components/dashboard/privacy-workspace-reset";
import { PrivacyCenterSummary } from "@/components/dashboard/privacy-center-summary";
export default async function PrivacyPage(){
 const user=await requireAuthenticatedUser();
 const businessId=await resolveActiveBusiness(user.userId,user.activeBusinessId);
 if(!businessId)redirect("/onboarding");
 const member=await getMembership({userId:user.userId,businessId});
 if(member?.status!=="ACTIVE"||member.role!=="OWNER")redirect("/dashboard/settings");
 return <main dir="rtl" className="mx-auto w-full max-w-[800px] space-y-5 pb-12">
 <Link href="/dashboard/settings" className="text-xs font-bold text-primary">الإعدادات</Link>
 <header className="relative isolate overflow-hidden rounded-[2rem] border border-white/10 bg-[var(--brand-ink)] text-[var(--brand-white)] shadow-[0_30px_80px_rgb(0_0_0/0.45)]">
        <div aria-hidden="true" className="absolute -top-24 start-1/3 h-64 w-64 rounded-full bg-[var(--brand-signal)]/10 blur-3xl" />
        <div className="relative px-6 py-9 sm:px-9 sm:py-11">
          <p className="inline-flex items-center gap-2 rounded-full border border-[var(--brand-signal)]/35 bg-white/[0.06] px-3 py-1 text-xs font-black text-[var(--brand-signal)] backdrop-blur">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--brand-signal)] shadow-[0_0_12px_var(--brand-signal)]" />
            التحكم في بيانات واتساب
          </p>
          <h1 className="mt-4 font-display text-4xl font-black leading-[1.18] sm:text-6xl">مركز الخصوصية</h1>
          <p className="mt-3 max-w-lg text-sm leading-7 text-white/70">ابدأ باختيار المحادثات التي يتعامل معها الموظف الذكي، ثم راجع بيانات نشاطك وحدد مدة الاحتفاظ بها. إجراءات المسح في نهاية الصفحة.</p>
        </div>
      </header>
 <SettingsPrivacyMode/><SettingsPrivateContacts/><PrivacyCenterSummary/><PrivacyRetentionPreference/>
 <section className="space-y-2 rounded-[1.75rem] border border-border/50 bg-surface/35 p-6 backdrop-blur-xl"><h2 className="text-sm font-black">استيراد المحادثات القديمة</h2><p className="text-xs text-muted-foreground">تغيير اختيار الاستيراد عند ربط الرقم. لا يؤدي إيقاف الاستيراد إلى محو السجل الموجود.</p><Link href="/dashboard/settings?whatsapp=1" className="inline-flex min-h-11 items-center rounded-full border border-border/70 bg-card/50 px-4 py-2 text-xs font-bold backdrop-blur transition hover:border-primary/50 hover:text-primary">إعدادات اتصال واتساب</Link></section>
 <PrivacyWorkspaceReset/>
 </main>;
}
