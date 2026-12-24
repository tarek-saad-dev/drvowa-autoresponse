import { redirect } from "next/navigation";
import Link from "next/link";
import { requireAuthenticatedUser } from "@/lib/tenancy/require-user";
import { resolveActiveBusiness } from "@/lib/tenancy/active-business";
import {
  PRICING_V1_PLANS,
  PRICING_V1_ADDONS,
  PRICING_V1_COMING_SOON,
} from "@/modules/pricing/pricing-v1-catalog";

const format = (n: number) => new Intl.NumberFormat("en-US").format(n);
const addonNames: Record<string, string> = {
  replies_250: "250 رد إضافي", replies_1000: "1,000 رد إضافي",
  replies_3000: "3,000 رد إضافي", seat_1: "موظف إضافي",
  seats_5: "5 موظفين إضافيين", voice_60: "60 دقيقة صوت",
  voice_200: "200 دقيقة صوت", assisted_setup: "إعداد الموظف بمعرفتنا",
  knowledge_import: "استيراد المعرفة", team_training: "تدريب الفريق",
};

/** Preview only: not a checkout, and never replaces the live billing catalog. */
export default async function PricingPreviewPage() {
  const user = await requireAuthenticatedUser();
  const businessId = await resolveActiveBusiness(user.userId, user.activeBusinessId);
  if (!businessId) redirect("/onboarding");
  if (process.env.DRVO_PRICING_V1_PREVIEW !== "true") redirect("/dashboard/billing");

  return (
    <main className="mx-auto w-full max-w-5xl space-y-7 pb-14" dir="rtl">
      <header className="space-y-2">
        <Link href="/dashboard/billing" className="rounded-md text-sm text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">العودة للاشتراك والاستخدام</Link>
        <h1 className="font-display text-4xl font-black leading-[1.18] sm:text-6xl">الباقات الجديدة</h1>
        <p className="text-sm text-muted-foreground">معاينة فقط — الأسعار المعروضة هنا غير مفعّلة للدفع. اشتراكك الحالي وشروطه لم تتغير.</p>
      </header>
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="الباقات المقترحة">
        {PRICING_V1_PLANS.map((plan, planIndex) => (
          <article key={plan.code} className={`min-w-0 space-y-3 rounded-[1.75rem] border p-6 backdrop-blur-xl ${plan.code === "PRO" ? "border-primary/50 bg-card/70 shadow-[0_30px_70px_rgb(0_0_0/0.4)] lg:-mt-4 lg:pb-9" : planIndex % 2 ? "border-border/50 bg-surface/40 lg:mt-8" : "border-border/50 bg-surface/40 lg:mt-4"}`}>
            <div className="font-display text-2xl font-black">{plan.nameAr}</div>
            <div className={`drvo-data font-black ${plan.code === "PRO" ? "text-5xl text-primary" : "text-4xl"}`}>{format(plan.monthlyEgp)} <span className="text-xs font-normal text-muted-foreground">ج / شهر</span></div>
            {plan.code === "FREE" ? (
              <p className="text-sm text-muted-foreground">30 رد لمرة واحدة أو 7 أيام، أيهما أسبق</p>
            ) : (
              <p className="text-sm text-muted-foreground">{format(plan.annualEgp)} ج سنويًا، تدفع مقدمًا</p>
            )}
            <ul className="space-y-2 text-sm">
              <li>{format(plan.aiReplies)} رد ذكي {plan.code === "FREE" ? "إجمالًا" : "/ شهر"}</li>
              <li>{format(plan.seats)} مستخدم</li>
              <li>{format(plan.knowledgeItems)} معلومة للنشاط</li>
              <li>رقم واتساب واحد</li>
            </ul>
            <p className="text-xs text-muted-foreground">الاشتراك غير متاح من المعاينة</p>
          </article>
        ))}
      </section>
      <section className="space-y-3">
        <h2 className="font-display text-3xl font-black">الإضافات المقترحة</h2>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {PRICING_V1_ADDONS.map((addon) => (
            <div key={addon.code} className="flex items-center justify-between gap-3 rounded-[1.25rem] border border-border/50 bg-card/45 p-4 text-sm backdrop-blur transition hover:border-primary/40">
              <span>{addonNames[addon.code] ?? addon.code}</span>
              <strong className="whitespace-nowrap">{("priceIsStartingFrom" in addon && addon.priceIsStartingFrom) ? "من " : ""}{format(addon.priceEgp)} ج</strong>
            </div>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">الأسعار نهائية مبدئيًا من ناحية التصميم فقط، ولم يتم تفعيل شراء الإضافات.</p>
      </section>
      {PRICING_V1_COMING_SOON.includes("multiple_whatsapp_numbers") && (
        <section className="rounded-[1.5rem] border border-dashed border-border/70 bg-surface/30 p-6 backdrop-blur">
          <h2 className="font-semibold">أكثر من رقم واتساب — قريبًا</h2>
          <p className="mt-1 text-sm text-muted-foreground">كل باقة حاليًا تدعم رقم واتساب واحد، والتعدد غير متاح للشراء.</p>
        </section>
      )}
    </main>
  );
}
