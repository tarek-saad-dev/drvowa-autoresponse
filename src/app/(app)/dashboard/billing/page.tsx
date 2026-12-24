import { getReplyAddonBalance } from "@/modules/pricing/addon-balance";
import { cookies } from "next/headers";
import { getPublicPromo } from "@/modules/pricing/public-promo";
import { AddonPurchasesClient } from "@/components/dashboard/addon-purchases-client";
import { getV1FreeTrialUsage } from "@/modules/pricing/free-trial-usage";
import { isPricingV1PaymentEnabled, quotePricingV1 } from "@/modules/pricing/payment-quote";
import Link from "next/link";
import { redirect } from "next/navigation";

import { BillingPlansClient } from "@/components/dashboard/billing-plans-client";
import { BillingCustomerActions } from "@/components/dashboard/billing-customer-actions";
import { customerRefundStatus, listCustomerRefundPayments } from "@/modules/billing/customer-account-actions";
import { requireBusinessMembership } from "@/lib/tenancy/require-membership";
import { resolveActiveBusiness } from "@/lib/tenancy/active-business";
import { requireAuthenticatedUser } from "@/lib/tenancy/require-user";
import { subscriptionStatusLabel } from "@/lib/ui/labels";
import { getScheduledBillingChange } from "@/modules/billing/documents";
import {
  getInstaPayDisplayConfig,
  isManualInstaPayEnabled,
} from "@/modules/billing/instapay-config";
import { getBusinessPaymentStatus } from "@/modules/billing/manual-payment-service";
import { getBillingOverview, listActivePlans } from "@/modules/billing/service";
import { listUsageEvents } from "@/modules/usage/service";

function formatDate(value: Date | null | undefined): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat("ar-EG-u-nu-latn", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(value);
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

function paymentStatusLabel(status: string): string {
  if (status === "AWAITING_TRANSFER") return "بانتظار التحويل";
  if (status === "PENDING") return "قيد المراجعة";
  if (status === "REJECTED") return "تعذر اعتماد الدفع";
  return "—";
}

function UsageMeter({
  title,
  used,
  limit,
}: {
  title: string;
  used: number;
  limit: number | null | undefined;
}) {
  const safeLimit = limit != null && limit > 0 ? limit : null;
  const bounded = safeLimit !== null;
  const percent = safeLimit !== null ? Math.min(100, Math.max(0, (used / safeLimit) * 100)) : 0;
  const remaining = safeLimit !== null ? Math.max(0, safeLimit - used) : null;
  return (
    <article className="min-w-0 space-y-4 px-1 py-2 sm:px-6 sm:first:ps-1">
      <div className="space-y-1">
        <h3 className="text-sm font-medium text-muted-foreground">{title}</h3>
        <p className="drvo-data text-5xl font-black tabular-nums" dir="ltr">
          {formatNumber(used)}
          <span className="text-sm font-medium text-muted-foreground">
            {safeLimit !== null ? ` / ${formatNumber(safeLimit)}` : " · بلا حد"}
          </span>
        </p>
      </div>
      <div
        role={bounded ? "progressbar" : undefined}
        aria-label={bounded ? title : undefined}
        aria-valuemin={bounded ? 0 : undefined}
        aria-valuemax={safeLimit ?? undefined}
        aria-valuenow={safeLimit !== null ? Math.min(used, safeLimit) : undefined}
        className="h-2 overflow-hidden rounded-full bg-secondary/70"
      >
        <div
          className={`h-full rounded-full ${percent >= 85 ? "bg-warning shadow-[0_0_16px_color-mix(in_srgb,var(--warning)_55%,transparent)]" : "bg-primary shadow-[0_0_16px_color-mix(in_srgb,var(--primary)_55%,transparent)]"}`}
          style={{ width: bounded ? `${percent}%` : "0%" }}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        {remaining === null ? "استخدام غير محدود حسب الباقة" : `المتبقي ${formatNumber(remaining)}`}
      </p>
    </article>
  );
}

function eventTypeLabel(type: string) {
  if (type === "AI_REPLY_GENERATED") return "رد الموظف الذكي";
  if (type === "WHATSAPP_OUTBOUND_MESSAGE") return "رسالة واتساب";
  return "استخدام مسجّل";
}

export default async function BillingPage() {
  const user = await requireAuthenticatedUser();
  const businessId = await resolveActiveBusiness(
    user.userId,
    user.activeBusinessId,
  );
  if (!businessId) redirect("/onboarding");

  const promoCookies=await cookies();
  const claimedCode=promoCookies.get("drvo_promo_code")?.value??null;
  const savedPromo=claimedCode?await getPublicPromo(claimedCode):null;
  const claimedInterval=promoCookies.get("drvo_promo_interval")?.value;
  const claimedPlan=promoCookies.get("drvo_promo_plan")?.value;
  const manualEnabled = isManualInstaPayEnabled();
  const [overview, availablePlans, paymentStatus, scheduled, events, refunds, membership] = await Promise.all([
    getBillingOverview({ businessId }),
    listActivePlans(),
    getBusinessPaymentStatus({ businessId }),
    getScheduledBillingChange(businessId),
    listUsageEvents({ businessId, limit: 12 }),
    listCustomerRefundPayments(businessId),
    requireBusinessMembership(user.userId, businessId),
  ]);
  const canManageBilling = membership.role === "OWNER" || membership.role === "ADMIN";

  const addonBalance = await getReplyAddonBalance(businessId);
  const plan = overview.plan;
  const freeTrial = plan?.code === "FREE" ? await getV1FreeTrialUsage(businessId) : null;
  const sub = overview.subscription;
  const latest = paymentStatus.pending ?? paymentStatus.open ??
    (paymentStatus.latest?.status === "REJECTED" ? paymentStatus.latest : null);
  const awaitingTransfer = latest?.status === "AWAITING_TRANSFER";
  const pendingReview = latest?.status === "PENDING";
  const rejected = latest?.status === "REJECTED";
  const privateUnlimited = plan?.code === "PRIVATE_UNLIMITED";
  const paid = Boolean(plan && plan.code !== "FREE" && !privateUnlimited);
  const grace = Boolean(paid && sub?.periodEndUtc && sub.periodEndUtc <= new Date());
  const scheduledIncomplete = Boolean(scheduled && scheduled.Kind !== "CANCEL" && !scheduled.PlanDisplayName);
  const inconsistent = !sub || !plan ||
    (sub.status === "ACTIVE" && !overview.canAct && !grace) ||
    (sub.periodStartUtc && sub.periodEndUtc && sub.periodEndUtc <= sub.periodStartUtc);
  const needsAttention = Boolean(inconsistent || scheduledIncomplete);
  const exhausted = (used: number, max: number | null | undefined) =>
    max != null && max > 0 && used >= max;
  const nearExhaustion = Boolean(plan && (
    exhausted(overview.aiUsed, plan.monthlyAiReplies) ||
    exhausted(overview.whatsappOutboundUsed, plan.monthlyWhatsAppOutbound)
  ));
  const statusText = needsAttention
    ? "يحتاج مراجعة"
    : grace
      ? "فترة سماح"
      : overview.canAct
        ? subscriptionStatusLabel(sub?.status)
        : sub?.status === "PAST_DUE"
          ? "متأخر الدفع"
          : sub?.status === "EXPIRED" || sub?.status === "CANCELED"
            ? subscriptionStatusLabel(sub?.status)
            : "غير متاح";
  const statusTone = needsAttention || grace || !overview.canAct
    ? "bg-warning-soft text-warning"
    : "bg-success-soft text-success";
  const catalogPrice = plan?.monthlyPriceAmount;
  const currency = plan?.currencyCode ?? "EGP";
  const priceText = privateUnlimited ? "مجانية — باقة خاصة" : plan?.code === "FREE"
    ? "مجانية"
    : catalogPrice == null
      ? "غير محدد"
      : `${formatNumber(catalogPrice)} ${currency}`;

  const otherLimits = [
    { label: "أرقام واتساب", used: overview.whatsappConnectionsUsed, max: plan?.maxWhatsAppConnections },
    { label: "موظفو الاستقبال", used: overview.agentsUsed, max: plan?.maxAgents },
    { label: "المعلومات النشطة", used: overview.activeKnowledgeUsed, max: plan?.maxActiveKnowledgeItems },
  ];

  return (
    <main className="mx-auto w-full max-w-[980px] space-y-10 pb-12">
      <header className="relative isolate overflow-hidden rounded-[2rem] border border-white/10 bg-[var(--brand-ink)] text-[var(--brand-white)] shadow-[0_30px_80px_rgb(0_0_0/0.45)]">
        {/* Decorative brand still: the copy over it carries the meaning. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/employee-first-day.jpg" alt="" aria-hidden="true"
          className="absolute inset-0 h-full w-full object-cover object-[18%_center] opacity-55" />
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-l from-[var(--brand-ink)] via-[var(--brand-ink)]/82 to-[var(--brand-ink)]/25" />
        <div className="relative px-6 py-9 sm:px-9 sm:py-12">
          <p className="inline-flex items-center gap-2 rounded-full border border-[var(--brand-signal)]/35 bg-white/[0.06] px-3 py-1 text-xs font-black text-[var(--brand-signal)] backdrop-blur">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--brand-signal)] shadow-[0_0_12px_var(--brand-signal)]" />
            حسابك
          </p>
          <h1 className="mt-4 font-display text-4xl font-black leading-[1.18] sm:text-6xl">الاشتراك والاستخدام</h1>
          <p className="mt-3 max-w-md text-sm leading-7 text-white/70">
            باقتك، استهلاكك، ومدفوعاتك في مكان واحد.
          </p>
        </div>
      </header>

      {addonBalance.activeLots > 0 ? (
        <section className="rounded-[1.75rem] border border-warning/30 bg-warning-soft/35 p-6 shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] backdrop-blur-xl sm:p-7">
          <h2 className="drvo-section-title">رصيد الردود الإضافية</h2>
          <p className="drvo-data mt-3 text-5xl font-black tabular-nums text-warning">{formatNumber(addonBalance.availableReplies)}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            الرصيد المسجل وغير المنتهي · أقرب انتهاء: {formatDate(addonBalance.nearestExpiryUtc)}
          </p>
          <p className="mt-2 text-xs text-muted-foreground">الاستهلاك التلقائي من الإضافات لم يُفعّل بعد.</p>
        </section>
      ) : null}
      {freeTrial ? (
        <section className="rounded-[1.75rem] border border-warning/30 bg-warning-soft/35 p-6 shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] backdrop-blur-xl sm:p-7" aria-label="التجربة المجانية">
          <h2 className="drvo-section-title">تجربتك المجانية</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {freeTrial.expired || freeTrial.remaining === 0
              ? "انتهت ردود التجربة المجانية. اشترك لتفعيل ردود AI."
              : `متبقي ${formatNumber(freeTrial.remaining)} من 30 رد ذكي إجمالًا`}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            تاريخ انتهاء الردود: {formatDate(freeTrial.expiresAtUtc)} · الرصيد لا يتجدد شهريًا
          </p>
        </section>
      ) : null}

      {needsAttention ? (
        <div role="alert" className="rounded-2xl bg-warning-soft/70 px-5 py-4 text-sm leading-7 text-warning">
          معلومات الاشتراك أو التغيير المجدول تحتاج مراجعة. لا تعتمد على حالة التفعيل أو أي مبلغ قبل التأكد من بيانات الحساب.
        </div>
      ) : grace ? (
        <div role="status" className="rounded-2xl bg-warning-soft/70 px-5 py-4 text-sm leading-7 text-warning">
          انتهت فترة الاشتراك المدفوعة يوم {formatDate(sub?.periodEndUtc)}. أنت في فترة السماح قبل التحويل للباقة المجانية؛ راجع التجديد.
        </div>
      ) : nearExhaustion ? (
        <div role="status" className="rounded-2xl bg-warning-soft/70 px-5 py-4 text-sm leading-7 text-warning">
          وصلت للحد المتاح من بعض استخدامات باقتك. راجع الأرقام أدناه أو غيّر الباقة.
        </div>
      ) : null}

      <section aria-label="باقتك الحالية" className="rounded-[2rem] border border-border/60 bg-card/55 p-6 shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_24px_60px_rgb(0_0_0/0.28)] backdrop-blur-xl sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <p className="drvo-eyebrow">باقتك الحالية</p>
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="font-display text-5xl font-black leading-tight sm:text-6xl">{plan?.displayName ?? "غير محددة"}</h2>
              <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${statusTone}`}>
                {statusText}
              </span>
            </div>
            <p className="text-sm text-muted-foreground">
              {sub?.periodEndUtc
                ? `نهاية الفترة الحالية: ${formatDate(sub.periodEndUtc)}`
                : privateUnlimited ? "باقة خاصة بلا موعد انتهاء أو تجديد"
                : plan?.code === "FREE"
                  ? "الباقة المجانية بدون موعد انتهاء محدد"
                  : "لا يوجد موعد تجديد مؤكد"}
            </p>
            {!overview.canAct && !needsAttention ? (
              <p className="text-xs text-warning">التشغيل غير متاح في حالة الاشتراك الحالية.</p>
            ) : null}
          </div>
          <div className="space-y-1 sm:text-end">
            <p className="text-xs text-muted-foreground">السعر الأساسي للباقة</p>
            <p className="drvo-data text-4xl font-black tabular-nums text-primary">{priceText}</p>
            {catalogPrice != null && catalogPrice > 0 ? (
              <p className="text-xs text-muted-foreground">
                السعر الشهري المعلن، وقد يختلف المدفوع حسب الخصومات ودورة الفوترة
              </p>
            ) : null}
          </div>
        </div>
        {scheduled && !scheduledIncomplete ? (
          <p className="mt-5 rounded-2xl border border-border/50 bg-surface/45 px-4 py-3 text-xs leading-6 text-muted-foreground backdrop-blur">
            التغيير المجدول: {scheduled.Kind === "CANCEL"
              ? "الانتقال إلى المجاني"
              : `الانتقال إلى ${scheduled.PlanDisplayName}`} يوم {formatDate(scheduled.EffectiveAtUtc)}. لا يعني ذلك أنه طُبّق الآن.
          </p>
        ) : null}
        {!privateUnlimited ? <div className="mt-7 border-t border-border/60 pt-6">
          <BillingPlansClient
            initialDiscountCode={savedPromo?.code??null}
            initialBillingInterval={claimedInterval==="ANNUAL"?"ANNUAL":"MONTHLY"}
            promoPlanCode={savedPromo&&["STARTER","PRO","BUSINESS"].includes(claimedPlan??"")
              ?claimedPlan:null}
            enabled={manualEnabled}
            canManage={canManageBilling}
            currentPlanCode={plan?.code ?? null}
            instructions={manualEnabled ? getInstaPayDisplayConfig() : null}
            initialOpenIntent={awaitingTransfer && paymentStatus.open
              ? {
                  paymentRequestId: paymentStatus.open.paymentRequestId,
                  paymentReference: paymentStatus.open.paymentReference,
                  amount: paymentStatus.open.amount,
                  originalAmount:paymentStatus.open.subtotalMinor!=null?paymentStatus.open.subtotalMinor/100:paymentStatus.open.amount,
                  discountAmount:(paymentStatus.open.discountMinor??0)/100,
                  discountCode:paymentStatus.open.discountCode??null,
                  currencyCode: paymentStatus.open.currencyCode,
                  planDisplayName: paymentStatus.open.requestedPlanDisplayName,
                  billingInterval: paymentStatus.open.billingInterval ?? "MONTHLY",
                  planCode: paymentStatus.open.requestedPlanCode,
                }
              : null}
            initialPendingReview={pendingReview}
            v1Quotes={isPricingV1PaymentEnabled() ? Object.fromEntries(["STARTER", "PRO", "BUSINESS"].map((code) => [code, { monthly: quotePricingV1(code, "MONTHLY").amount, annual: quotePricingV1(code, "ANNUAL").amount }])) : null}
            plans={availablePlans.map((item) => ({
              code: item.code,
              displayName: item.displayName,
              monthlyPriceAmount: item.monthlyPriceAmount ?? null,
              currencyCode: item.currencyCode ?? "EGP",
              maxWhatsAppConnections: item.maxWhatsAppConnections ?? null,
              maxAgents: item.maxAgents ?? null,
              maxActiveKnowledgeItems: item.maxActiveKnowledgeItems ?? null,
              monthlyAiReplies: item.monthlyAiReplies ?? null,
              monthlyWhatsAppOutbound: item.monthlyWhatsAppOutbound ?? null,
            }))}
          />
          <BillingCustomerActions
            mode="cancellation"
            paid={paid}
            canManage={canManageBilling}
            periodEnd={sub?.periodEndUtc?.toISOString() ?? null}
            scheduledKind={scheduled?.Kind ?? null}
          />
        </div> : null}
      </section>

      <section className="space-y-5 rounded-[2rem] border border-border/60 bg-card/45 p-6 shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] backdrop-blur-xl sm:p-8" aria-labelledby="usage-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="usage-heading" className="drvo-section-title">استخدامك هذا الشهر</h2>
          <p className="text-xs text-muted-foreground">
            {privateUnlimited ? "تسجيل الاستهلاك فقط — بلا حصة شهرية" : `تتجدد حدود الرسائل والردود في ${formatDate(overview.usagePeriod.usagePeriodEndUtc)}`}
          </p>
        </div>
        <div className="grid gap-y-6 sm:grid-cols-2 [&>*+*]:border-s [&>*+*]:border-border/60 max-sm:[&>*]:border-s-0">
          <UsageMeter title="ردود الموظف الذكي" used={overview.aiUsed} limit={plan?.monthlyAiReplies} />
          <UsageMeter title="رسائل واتساب الصادرة" used={overview.whatsappOutboundUsed} limit={plan?.monthlyWhatsAppOutbound} />
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          دي أرقام عداد الباقة للشهر الحالي، وهي نفس الأرقام المعروضة في لوحة التحكم. صادر واتساب يشمل ردود AI والرسائل اليدوية والحملات ورموز التحقق، فممكن يختلف عن عدد الرسائل المحفوظة في المحادثات.
        </p>
        {!privateUnlimited && process.env.DRVO_PRICING_V1_ADDON_DRAFTS === "true" ? <AddonPurchasesClient /> : null}

      <details className="group border-t border-border/60">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 py-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
            <span className="text-sm font-black">باقي حدود الباقة</span>
            <span aria-hidden="true" className="text-muted-foreground transition-transform group-open:rotate-90">‹</span>
          </summary>
          <div className="grid gap-5 py-4 sm:grid-cols-3">
            {otherLimits.map((metric) => (
              <div className="space-y-1" key={metric.label}>
                <p className="text-xs text-muted-foreground">{metric.label}</p>
                <p className="text-base font-bold tabular-nums" dir="ltr">
                  {formatNumber(metric.used)} / {metric.max != null ? formatNumber(metric.max) : "بلا حد"}
                </p>
              </div>
            ))}
            <p className="text-xs leading-5 text-muted-foreground sm:col-span-3">
              عداد واتساب يعرض الاتصالات النشطة، وقد تحجز الاتصالات قيد الربط مكانًا من الحد المتاح.
            </p>
          </div>
        </details>
      </section>

      <section className="space-y-5 rounded-[1.75rem] border border-border/50 bg-surface/35 p-6 backdrop-blur-xl sm:p-7" aria-labelledby="payment-heading">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="payment-heading" className="drvo-section-title">المدفوعات والفواتير</h2>
          <Link href="/dashboard/billing/documents" className="rounded-md text-sm font-bold text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            الفواتير والإيصالات
          </Link>
        </div>
        {latest && (awaitingTransfer || pendingReview || rejected) ? (
          <div className="space-y-3 rounded-[1.5rem] border border-warning/25 bg-warning-soft/30 p-5 backdrop-blur sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <p className="font-bold">{paymentStatusLabel(latest.status)}</p>
                <p className="text-xs text-muted-foreground">
                  طلب {latest.requestedPlanDisplayName} · المبلغ {formatNumber(latest.amount)} {latest.currencyCode}
                </p>
              </div>
              <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${rejected
                ? "bg-destructive/10 text-destructive"
                : "bg-warning-soft text-warning"}`}>
                {paymentStatusLabel(latest.status)}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              مرجع الدفع: <b dir="ltr" className="inline-block font-mono">{latest.paymentReference}</b>
            </p>
            {pendingReview ? (
              <p className="text-sm text-muted-foreground">
                استلمنا تأكيد التحويل، وبنراجعه. مش معنى كده إن الدفع اتعتمد أو الباقة اتفعّلت.
              </p>
            ) : rejected ? (
              <p className="text-sm text-destructive">
                {latest.reviewNote || "طلب الدفع لم يُعتمد. راجع البيانات قبل تقديم طلب جديد."}
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">
                الطلب لسه بانتظار التحويل. افتح تعليمات الدفع وقت ما تكون جاهز.
              </p>
            )}
          </div>
        ) : (
          <p className="text-sm leading-7 text-muted-foreground">
            مفيش طلب دفع محتاج متابعة حاليًا. تقدر تراجع مستنداتك من الفواتير والإيصالات.
          </p>
        )}
      </section>

      <BillingCustomerActions
        mode="refunds"
        canManage={canManageBilling}
        payments={refunds.map(payment => ({
          paymentRequestId: payment.PaymentRequestID,
          reference: payment.PaymentReference,
          planName: payment.PlanDisplayName,
          amount: Number(payment.Amount),
          currency: payment.CurrencyCode,
          paidAt: payment.ReviewedAtUtc?.toISOString() ?? null,
          invoiceNumber: payment.InvoiceNumber,
          status: customerRefundStatus(payment.RefundState, payment.CustomerRequestStatus),
          reviewNote: payment.CustomerReviewNote,
        }))}
      />

      <details className="group border-t border-border/60">
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 py-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          <span className="text-sm font-black">سجل الاستخدام</span>
          <span aria-hidden="true" className="text-muted-foreground transition-transform group-open:rotate-90">‹</span>
        </summary>
        <div className="divide-y divide-border/55">
          {events.length ? events.map((event) => (
            <div key={event.usageEventId} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
              <div>
                <p className="font-medium">{eventTypeLabel(event.eventType)}</p>
                <p className="text-xs text-muted-foreground">{formatDate(event.occurredAtUtc)}</p>
              </div>
              <span className="tabular-nums">+{formatNumber(event.quantity)}</span>
            </div>
          )) : (
            <p className="py-4 text-sm text-muted-foreground">لا يوجد استخدام مسجل حتى الآن.</p>
          )}
        </div>
      </details>
    </main>
  );
}
