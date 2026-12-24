import Link from "next/link";
import { BrandImage } from "@/components/ui/brand-image";
import { redirect } from "next/navigation";
import { resolveActiveBusiness } from "@/lib/tenancy/active-business";
import { requireAuthenticatedUser } from "@/lib/tenancy/require-user";
import { getReliabilityOverview } from "@/modules/reliability/service";
import { incidentLabelAr } from "@/modules/reliability/whatsapp-disconnect-alert-policy";

const labels: Record<string, string> = {
  RUNTIME_NOT_INGESTED: "واتساب التقط رسالة ولم تظهر في درڤو",
  AI_REPLY_MISSING: "آخر رسالة مؤهلة بلا رد مؤكد أو محاولة رد جارية",
  AI_WORKER_UNAVAILABLE: "خدمة الرد التلقائي غير متاحة مؤقتًا",
};

export default async function ReliabilityPage() {
  const user = await requireAuthenticatedUser();
  const businessId = await resolveActiveBusiness(user.userId, user.activeBusinessId);
  if (!businessId) redirect("/onboarding");
  const { counters, incidents } = await getReliabilityOverview(businessId);
  const c = counters ?? { captured: 0, stored: 0, missing: 0, unacknowledged: 0, openIncidents: 0, aiSent: 0, aiFailed: 0, handoffPending: 0, escalations: 0, escalationNotificationsSent: 0, escalationsAcknowledged: 0, escalationsAnswered: 0, autoResumed: 0, resumedOnTime: 0, overdueResumes: 0 };
  const tiles = [
    { label: "رسائل واتساب المرصودة (24 ساعة)", value: c.captured },
    { label: "ظهرت في درڤو", value: c.stored },
    { label: "لم تظهر في درڤو بعد دقيقتين", value: c.missing },
    { label: "بانتظار تأكيد الاستقبال", value: c.unacknowledged },
    { label: "ردود ذكية أُرسلت", value: c.aiSent },
    { label: "ردود ذكية فشلت", value: c.aiFailed },
    { label: "محادثات مع الفريق", value: c.handoffPending },
    { label: "حوادث مفتوحة", value: c.openIncidents },
    { label: "تصعيدات للتدخل البشري (24 ساعة)", value: c.escalations },
    { label: "إشعارات المالك التي أُرسلت", value: c.escalationNotificationsSent },
    { label: "تصعيدات تم تأكيد استلامها", value: c.escalationsAcknowledged },
    { label: "تصعيدات تلاها رد بشري", value: c.escalationsAnswered },
    { label: "عودة تلقائية بعد 30 دقيقة", value: c.autoResumed },
    { label: "عودة تلقائية خلال 32 دقيقة", value: c.resumedOnTime },
    { label: "محادثات متأخرة عن موعد العودة", value: c.overdueResumes },
  ];
  const captureCoverage = Number(c.captured) > 0
    ? ((Number(c.stored) / Number(c.captured)) * 100).toFixed(1) + "%"
    : "—";
  const resumedWithinSla = Number(c.autoResumed) > 0
    ? ((Number(c.resumedOnTime) / Number(c.autoResumed)) * 100).toFixed(1) + "%"
    : "—";
  const acknowledgedRate = Number(c.escalations) > 0
    ? ((Number(c.escalationsAcknowledged) / Number(c.escalations)) * 100).toFixed(1) + "%"
    : "—";
  return (
    <div dir="rtl" className="mx-auto w-full max-w-[1080px] space-y-12 pb-12">
      {/* Night shift: the employee on watch, coverage as the one huge number. */}
      <header className="drvo-scene rounded-[1.75rem] shadow-[0_24px_70px_rgb(0_0_0/0.45)]">
        <BrandImage scene name="employeeNightShift" imgClassName="object-[center_30%]" />
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-l from-brand-ink via-brand-ink/74 to-transparent" />
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-brand-ink/94 via-transparent to-brand-ink/30" />
        <div className="relative z-10 flex min-h-[340px] flex-col justify-between gap-6 px-5 py-6 sm:px-8 sm:py-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="drvo-eyebrow !text-brand-signal">مركز الموثوقية · آخر 24 ساعة</p>
            <Link href="/dashboard/inbox" className="inline-flex min-h-11 items-center rounded-full bg-primary px-5 text-sm font-black text-primary-foreground shadow-[0_10px_32px_color-mix(in_srgb,var(--primary)_40%,transparent)] hover:bg-primary-hover">فتح المحادثات</Link>
          </div>
          <div className="max-w-2xl">
            <h1 className="text-[clamp(2rem,5.4vw,3.5rem)] font-black leading-[1.18] [text-wrap:balance]">موظفك صاحي وبيرد؟</h1>
            <p className="mt-2.5 max-w-xl text-sm leading-7 text-white/78 sm:text-[15px]">مؤشرات من السجلات الفعلية، مش نسب نجاح تقديرية. آخر 24 ساعة باستثناء الحوادث المفتوحة.</p>
          </div>
          <div className="flex flex-wrap items-end gap-x-12 gap-y-5">
            <div>
              <p className="drvo-data text-7xl font-black leading-none text-brand-signal sm:text-8xl" dir="ltr">{captureCoverage}</p>
              <p className="mt-2 text-xs font-bold text-white/65">من الرسائل المرصودة ظهرت في درڤو</p>
            </div>
            <dl className="flex items-end gap-8 sm:gap-10">
              <div>
                <dd className="drvo-data text-4xl font-black leading-none sm:text-5xl">{Number(c.aiSent ?? 0).toLocaleString("en-US")}</dd>
                <dt className="mt-1.5 text-xs font-bold text-white/65">رد ذكي أُرسل</dt>
              </div>
              <div>
                <dd className={"drvo-data text-4xl font-black leading-none sm:text-5xl " + (Number(c.openIncidents) > 0 ? "text-warning" : "")}>{Number(c.openIncidents ?? 0).toLocaleString("en-US")}</dd>
                <dt className="mt-1.5 text-xs font-bold text-white/65">حادثة مفتوحة</dt>
              </div>
              <div>
                <dd className="drvo-data text-4xl font-black leading-none sm:text-5xl">{Number(c.handoffPending ?? 0).toLocaleString("en-US")}</dd>
                <dt className="mt-1.5 text-xs font-bold text-white/65">محادثة مع الفريق</dt>
              </div>
            </dl>
          </div>
          <div className="max-w-2xl">
            <p className="text-xs leading-6 text-white/60">نسبة التغطية دي للسجلات اللي وصلنا إثبات التقاطها فقط. مش ضمان إن كل الرسائل على واتساب اتشافَت أثناء انقطاع الاتصال، ونجاح الإرسال لا يثبت وصوله لهاتف العميل.</p>
            {Number(c.openIncidents) > 0 ? (
              <p className="mt-3 rounded-2xl border border-warning/40 bg-warning-soft/20 px-4 py-2.5 text-xs font-black leading-6 text-warning backdrop-blur-md">
                {`رغم النسبة دي، فيه ${Number(c.openIncidents).toLocaleString("en-US")} حادثة مفتوحة محتاجة متابعة — شوفها تحت في «الحوادث اللي محتاجة متابعة».`}
              </p>
            ) : null}
          </div>
        </div>
      </header>
      <section className="grid gap-10 md:grid-cols-2">
        <article className="border-t border-border/50 pt-6">
          <p className="text-xs font-bold text-muted-foreground">تأكيد استلام التصعيدات خلال آخر 24 ساعة</p>
          <p className="drvo-data mt-3 text-5xl font-black leading-none" dir="ltr">{acknowledgedRate}</p>
          <p className="mt-2 text-xs text-muted-foreground">تأكيد الاستلام من الموظف، مش مجرد إرسال إشعار واتساب.</p>
        </article>
        <article className="border-t border-border/50 pt-6">
          <p className="text-xs font-bold text-muted-foreground">عودة تلقائية خلال المهلة (30 دقيقة + دقيقتين سماح)</p>
          <p className="drvo-data mt-3 text-5xl font-black leading-none" dir="ltr">{resumedWithinSla}</p>
          <p className="mt-2 text-xs text-muted-foreground">من المحادثات التي عادت تلقائيًا في آخر 24 ساعة. لا تشمل الاستئناف اليدوي أو التصعيد المفتوح.</p>
        </article>
      </section>
      <section aria-label="كل المؤشرات" className="grid gap-x-10 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
        {tiles.map(tile => (
          <article key={tile.label} className="flex items-baseline justify-between gap-4 border-b border-border/50 pb-4">
            <p className="text-[13px] font-bold leading-6 text-muted-foreground">{tile.label}</p>
            <p className={"drvo-data shrink-0 text-3xl font-black leading-none " +
              (Number(tile.value ?? 0) > 0 && /لم تظهر|فشلت|مفتوحة|متأخرة/.test(tile.label) ? "text-warning" : "")}>
              {Number(tile.value ?? 0).toLocaleString("en-US")}
            </p>
          </article>
        ))}
      </section>
      <section className="drvo-flow-section">
        <div className="pb-5">
          <h2 className="text-2xl font-black">الحوادث اللي محتاجة متابعة</h2>
          <p className="mt-1 text-xs text-muted-foreground">المراقبة التلقائية بترصد المشاكل وبتقفل الحادثة لما تظهر أدلة إنها اتحلت. مش بنعيد إرسال رسالة نتيجتها مش مؤكدة.</p>
        </div>
        {incidents.length === 0 ? <p className="py-6 text-sm text-muted-foreground">مفيش حوادث مفتوحة مسجلة حاليًا. ده مش بديل عن التأكد من اتصال واتساب.</p> : (
          <div>
            {incidents.map(item => (
              <article key={item.incidentId} className="relative flex flex-wrap items-center justify-between gap-3 border-b border-border/50 py-5 ps-5 last:border-b-0 before:absolute before:inset-y-5 before:start-0 before:w-[3px] before:rounded-full before:bg-warning">
                <div className="min-w-0">
                  <p className="text-base font-black leading-7">{labels[item.incidentKind] ?? incidentLabelAr(item.incidentKind, item.detailCode)}</p>
                  <p className="mt-1 text-xs text-muted-foreground">بدأت {new Date(item.detectedAtUtc).toLocaleString("ar-EG-u-nu-latn")} · آخر رصد {new Date(item.lastSeenAtUtc).toLocaleString("ar-EG-u-nu-latn")}</p>
                </div>
                {item.conversationId ? (
                  <Link className="rounded-full border border-border px-4 py-2 text-xs font-bold hover:bg-secondary" href={`/dashboard/inbox?conversationId=${encodeURIComponent(item.conversationId)}`}>افتح الشات</Link>
                ) : item.incidentKind.startsWith("WHATSAPP_") ? (
                  <Link className="rounded-full border border-border px-4 py-2 text-xs font-bold hover:bg-secondary" href="/dashboard/whatsapp">راجع حالة واتساب وأعد الربط</Link>
                ) : <span className="text-xs text-muted-foreground">راجع حالة واتساب من الإعدادات</span>}
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
