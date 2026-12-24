import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { BrandImage } from "@/components/ui/brand-image";
import { Button } from "@/components/ui/button";

export default function CampaignsHubPage() {
  return (
    <div className="space-y-8" dir="rtl">
      <div className="relative overflow-hidden rounded-[28px] border border-border/60">
        <BrandImage
          name="employeeAtWork"
          className="absolute inset-0 h-full w-full opacity-45 [border-radius:0]"
          imgClassName="object-[center_30%]"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{
            backgroundImage:
              "linear-gradient(270deg, color-mix(in srgb, var(--background) 90%, transparent), color-mix(in srgb, var(--background) 48%, transparent) 58%, color-mix(in srgb, var(--background) 74%, transparent))",
          }}
        />
        <div className="relative max-w-2xl p-6 sm:p-8">
          <p className="drvo-eyebrow">الحملات</p>
          <h1 className="drvo-hero-title mt-2">مركز الحملات</h1>
          <p className="mt-2 text-sm leading-7 text-muted-foreground">
            كوّن جمهورًا من CRM أو استخدم شريحة محفوظة، اكتب الرسالة، ثم راجع
            المسودة والموافقات قبل بدء الإرسال يدويًا.
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Link href="/dashboard/campaigns/create">
              <Button type="button">ابدأ حملة ذكية</Button>
            </Link>
            <Badge variant="info">جديد · منشئ بالذكاء الاصطناعي</Badge>
          </div>
          <p className="mt-3 text-xs leading-6 text-muted-foreground">
            صف الجمهور بالعربي، راجع الأهلية، وعدّل الرسالة قبل إنشاء مسودة فقط —
            مفيش إرسال بيبدأ لوحده.
          </p>
        </div>
      </div>

      <div className="divide-y divide-border/50">
        <div className="flex flex-wrap items-center justify-between gap-3 py-5">
          <div className="min-w-0 max-w-2xl">
            <h2 className="text-lg font-black">مسودات الحملات والإرسال</h2>
            <p className="mt-1 text-sm leading-7 text-muted-foreground">
              راجع نص الرسالة واعتمدها وافحص المستلمين المؤهلين، ثم ابدأ الإرسال
              إذا كان المحرك مفعّلًا وبعد تأكيدك النهائي.
            </p>
          </div>
          <Link href="/dashboard/campaigns/drafts">
            <Button type="button" variant="outline">مراجعة المسودات والإرسال</Button>
          </Link>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 py-5">
          <div className="min-w-0 max-w-2xl">
            <h2 className="text-lg font-black">الشرائح المحفوظة</h2>
            <p className="mt-1 text-sm leading-7 text-muted-foreground">
              اختَر شريحة محفوظة وأنشئ حملة منها من غير إعادة كتابة شروط الجمهور.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/dashboard/crm/segments">
              <Button type="button" variant="secondary">عرض الشرائح</Button>
            </Link>
            <Link href="/dashboard/crm/follow-ups">
              <Button type="button" variant="ghost">المتابعات</Button>
            </Link>
          </div>
        </div>
      </div>

      <section aria-label="سجل ومسار العمل" className="border-t border-border/60 pt-6">
        <h2 className="drvo-section-title">سجل ومسار العمل</h2>
        <p className="mt-1 text-sm leading-7 text-muted-foreground">
          المسار الآمن: جمهور ← رسالة ← مسودة ← اعتماد النص وفحص الموافقات ← تأكيد
          بدء الإرسال.
        </p>
        <div className="mt-5 grid gap-6 sm:grid-cols-3">
          <div>
            <p className="font-display text-[34px] font-black leading-none tabular-nums text-primary">1</p>
            <p className="mt-2 font-black">تحديد الجمهور</p>
            <p className="mt-1 text-xs leading-6 text-muted-foreground">CRM + ERP مع معاينة الأهلية.</p>
          </div>
          <div>
            <p className="font-display text-[34px] font-black leading-none tabular-nums">2</p>
            <p className="mt-2 font-black">صياغة الرسالة</p>
            <p className="mt-1 text-xs leading-6 text-muted-foreground">مسودة قابلة للتعديل بالكامل.</p>
          </div>
          <div>
            <p className="font-display text-[34px] font-black leading-none tabular-nums text-warning">3</p>
            <p className="mt-2 font-black">مراجعة المستلمين والإرسال</p>
            <p className="mt-1 text-xs leading-6 text-muted-foreground">لا يبدأ الإرسال إلا بأمر صريح وبعد تحقق شروط الأهلية.</p>
          </div>
        </div>
      </section>
    </div>
  );
}
