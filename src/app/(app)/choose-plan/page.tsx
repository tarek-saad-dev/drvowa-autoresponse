import Link from "next/link";
import { cookies } from "next/headers";
import { getPublicPromo,previewPromoPrice } from "@/modules/pricing/public-promo";
import { redirect } from "next/navigation";
import { AppIcon } from "@/components/ui/app-icon";
import { OnboardingLogoutButton } from "@/components/onboarding/onboarding-logout-button";
import { requireAuthenticatedUser } from "@/lib/tenancy/require-user";
import { listBusinessesForUser } from "@/modules/businesses/service";
import { isPlatformAdminUser } from "@/modules/platform-admin/service";
import { listActivePlans } from "@/modules/billing/service";

const benefits = [
  "مساعد ذكي مخصص لنشاطك",
  "إدارة معلومات النشاط والردود",
  "مراجعة المحادثات والتحكم في الرد",
];

export default async function ChoosePlanPage() {
  const user = await requireAuthenticatedUser();
  const [businesses, admin, plans] = await Promise.all([
    listBusinessesForUser(user.userId),
    isPlatformAdminUser(user.userId),
    listActivePlans(),
  ]);
  if (admin) redirect("/admin");
  if (businesses.length) redirect("/dashboard/billing");

  const promoCode=(await cookies()).get("drvo_promo_code")?.value;
  const promo=promoCode?await getPublicPromo(promoCode):null;
  const paid = plans.filter((plan) => plan.status === "ACTIVE" && plan.code !== "FREE" && plan.monthlyPriceAmount != null && plan.monthlyPriceAmount > 0);
  return (
    <main dir="rtl" className="min-h-screen bg-background px-4 py-10 text-foreground sm:px-8 sm:py-14">
      <div className="mx-auto max-w-6xl">
        <div className="mb-5 flex justify-end">
          <OnboardingLogoutButton />
        </div>
        <header className="relative isolate mb-12 overflow-hidden rounded-[2rem] border border-white/10 bg-[var(--brand-ink)] text-[var(--brand-white)] shadow-[0_30px_80px_rgb(0_0_0/0.45)]">
          {/* Decorative brand still: the copy over it carries the meaning. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/welcome-handshake.jpg" alt="" aria-hidden="true"
            className="absolute inset-0 h-full w-full object-cover object-[center_32%] opacity-60" />
          <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-l from-[var(--brand-ink)] via-[var(--brand-ink)]/80 to-[var(--brand-ink)]/20" />
          <div className="relative px-6 py-10 sm:px-10 sm:py-14">
            <span className="inline-flex items-center gap-2 rounded-full border border-[var(--brand-signal)]/35 bg-white/[0.06] px-3 py-1 text-xs font-black text-[var(--brand-signal)] backdrop-blur">
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--brand-signal)] shadow-[0_0_12px_var(--brand-signal)]" />
              باقتك في درڤو
            </span>
            <h1 className="mt-4 max-w-xl font-display text-4xl font-black leading-[1.18] sm:text-6xl">اختار الخطة المناسبة لشغلك</h1>
            <p className="mt-3 max-w-lg text-sm leading-7 text-white/70 sm:text-base">تقدر تختار باقة مدفوعة أو تبدأ مجانًا. مش هيتخصم منك أي مبلغ إلا بعد إتمام الدفع واعتماده.</p>
          </div>
        </header>
        {promo ? <div role="status" className="mx-auto mb-8 max-w-2xl rounded-[1.75rem] border border-warning/30 bg-warning-soft/35 p-6 text-center text-sm leading-7 backdrop-blur-xl">
          <b>عرضك الخاص محفوظ</b>
          <p className="mt-1 text-muted-foreground">
            كود <strong dir="ltr" className="font-mono">{promo.code}</strong>
            {" · "}{promo.kind==="PERCENT"?promo.value+"%":promo.value+" جنيه"} خصم على أول اشتراك مدفوع
            {promo.billingInterval==="ANNUAL"?" سنوي":promo.billingInterval==="MONTHLY"?" شهري":""}.
          </p>
          <p className="mt-1 text-xs text-muted-foreground">هنحسب المبلغ بعد الخصم وقت تجهيز طلب الدفع، وبعد ما تجهّز نشاطك.</p>
        </div> : null}
        {paid.length ? (
          <div className="grid gap-5 md:grid-cols-3">
            {paid.map((plan, planIndex) => (
              <article key={plan.planId} className={`relative flex min-w-0 flex-col overflow-hidden rounded-[1.75rem] border p-6 backdrop-blur-xl transition-colors motion-reduce:transition-none sm:p-7 ${plan.code === "PRO" ? "border-primary/50 bg-card/70 shadow-[inset_0_1px_0_rgb(255_255_255/0.07),0_30px_70px_rgb(0_0_0/0.4)] md:-mt-5 md:pb-11" : planIndex === 0 ? "border-border/50 bg-surface/40 hover:bg-surface/60 md:mt-7" : "border-border/50 bg-surface/40 hover:bg-surface/60 md:mt-12"}`}>
                {plan.code === "PRO" ? <span className="mb-4 inline-flex w-fit items-center gap-2 rounded-full border border-primary/40 bg-primary/10 px-3 py-1 text-xs font-black text-primary"><span aria-hidden="true" className="h-2 w-2 rounded-full bg-primary shadow-[0_0_10px_var(--primary)]" />الأكثر اختيارًا</span> : null}
                <h2 className="font-display text-3xl font-black">{plan.displayName}</h2>
                <p className={`drvo-data mt-5 font-black tabular-nums ${plan.code === "PRO" ? "text-6xl text-primary" : "text-5xl"}`} dir="ltr">{new Intl.NumberFormat("en-EG").format(plan.monthlyPriceAmount!)} {plan.currencyCode ?? "EGP"}</p>
                <p className="mt-1 text-sm text-muted-foreground">شهريًا · الدفع بعد تجهيز النشاط</p>
                {promo && promo.billingInterval!=="ANNUAL" && (!promo.planCode||promo.planCode===plan.code)
                 ? (()=>{const preview=previewPromoPrice({kind:promo.kind,value:promo.value,baseEgp:Number(plan.monthlyPriceAmount)});
                   return preview ? <p className="mt-2 text-sm font-bold text-primary">
                     بعد كود الخصم: {new Intl.NumberFormat("en-EG",{maximumFractionDigits:2}).format(preview.discountedEgp)} جنيه / شهر
                   </p> : null;
                 })() : null}
                <ul className="my-7 flex-1 space-y-3 text-sm leading-6">
                  {benefits.map((benefit) => <li key={benefit} className="flex items-start gap-2"><AppIcon name="check" className="mt-1 h-4 w-4 shrink-0 text-primary" />{benefit}</li>)}
                  <li className="flex items-start gap-2"><AppIcon name="check" className="mt-1 h-4 w-4 shrink-0 text-primary" />{plan.monthlyAiReplies?.toLocaleString("en-US") ?? "غير محدد"} رد ذكاء اصطناعي شهريًا</li>
                  <li className="flex items-start gap-2"><AppIcon name="check" className="mt-1 h-4 w-4 shrink-0 text-primary" />{plan.maxWhatsAppConnections ?? "غير محدد"} اتصال واتساب</li>
                </ul>
                <Link
                  href={`/onboarding?plan=${encodeURIComponent(plan.code)}`}
                  prefetch={false}
                  className="flex min-h-12 items-center justify-center gap-2 rounded-full bg-primary px-4 py-3 text-center font-black text-primary-foreground shadow-[0_0_24px_color-mix(in_srgb,var(--primary)_30%,transparent)] transition-colors hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none"
                >
                  اختار الباقة <AppIcon name="arrow-left" className="h-4 w-4" />
                </Link>
              </article>
            ))}
          </div>
        ) : (
          <div role="alert" className="rounded-[1.75rem] border border-border/60 bg-card/50 p-8 text-center backdrop-blur-xl">الباقات المدفوعة غير متاحة حاليًا. تقدر تبدأ مجانًا.</div>
        )}
        <div className="mt-12 flex flex-col items-center gap-4 rounded-[1.75rem] border border-border/50 bg-surface/35 p-6 text-center backdrop-blur-xl sm:flex-row sm:justify-between sm:p-7 sm:text-start">
          <div>
            <h2 className="drvo-section-title">عايز تجرّب الأول؟</h2>
            <p className="mt-1 text-sm text-muted-foreground">ابدأ بالخطة المجانية وبعدين تقدر ترقي في أي وقت.</p>
          </div>
          <Link
            href="/onboarding?plan=FREE"
            prefetch={false}
            className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full border border-border px-6 py-2.5 text-sm font-black text-foreground transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none"
          >
            ابدأ مجانًا <AppIcon name="arrow-left" className="h-4 w-4" />
          </Link>
        </div>
      </div>
    </main>
  );
}
