import Link from "next/link";
import { redirect } from "next/navigation";
import { ConnectionHealthStrip } from "@/components/dashboard/overview/connection-health-strip";
import { BillingHealthNotice } from "@/components/dashboard/overview/billing-health-notice";
import { deriveHomeBillingAlert } from "@/lib/dashboard/billing-alert";
import { getBillingOverview, getLastExpiredPaidPeriodEnd } from "@/modules/billing/service";
import { getV1FreeTrialUsage } from "@/modules/pricing/free-trial-usage";
import { RecentConversations, type OverviewConversation } from "@/components/dashboard/overview/recent-conversations";
import { PulseOverview, formatResponseSeconds } from "@/components/dashboard/pulse/pulse-overview";
import { PulseAutoRefresh } from "@/components/dashboard/pulse/auto-refresh";
import { LiveOwnership } from "@/components/dashboard/pulse/live-ownership";
import { getHumanOwnershipSnapshot } from "@/modules/ai/human-ownership";
import { isMissingObjectError } from "@/lib/db";
import { deriveReceptionistStatus } from "@/lib/dashboard/receptionist-status";
import { resolveActiveBusiness } from "@/lib/tenancy/active-business";
import { requireAuthenticatedUser } from "@/lib/tenancy/require-user";
import { listAgents } from "@/modules/agents/service";
import { getWhatsAppAiSetting } from "@/modules/ai";
import { getReceptionistOperationalHealth } from "@/modules/ai/operational-health";
import { getBusinessById } from "@/modules/businesses/service";
import { listItems } from "@/modules/knowledge/service";
import { listInboxConversations } from "@/modules/messaging";
import { getPulseSnapshot } from "@/modules/pulse/report";
import { pulseBounds, type PulsePeriod } from "@/modules/pulse/time";
import { getCanonicalBusinessMetrics } from "@/modules/metrics/canonical-metrics";

import { BrandImage } from "@/components/ui/brand-image";
import { AppIcon } from "@/components/ui/app-icon";

/**
 * Home, cinematic direction 1: the robot employee's scene fills the
 * first screen, live WhatsApp pill over it, one huge Arabic headline,
 * one amber glass strip for whoever waits on the owner, three big
 * numbers, then the rest flows on charcoal — no identical boxes.
 * Every number is the canonical unified metric (same as Inbox/billing).
 */
export default async function DashboardOverviewPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; view?: string }>;
}) {
  const params = await searchParams;
  const period: PulsePeriod =
    params.period === "month" ? "month" : params.period === "yesterday" ? "yesterday" : "today";
  const allReviews = params.view === "reviews";
  const user = await requireAuthenticatedUser();
  const businessId = await resolveActiveBusiness(user.userId, user.activeBusinessId);
  if (!businessId) redirect("/onboarding");
  const [business, agents, knowledgeItems, aiSetting, conversations, billing] = await Promise.all([
    getBusinessById({ businessId }),
    listAgents({ businessId }),
    listItems({ businessId }),
    getWhatsAppAiSetting({ businessId }),
    listInboxConversations({ businessId, limit: 5 }),
    getBillingOverview({ businessId }).catch((error) => {
      console.error("[billing] overview_unavailable", {
        reason: error instanceof Error ? error.name : "UNKNOWN",
      });
      return null;
    }),
  ]);
  let billingAlert: ReturnType<typeof deriveHomeBillingAlert> = null;
  if (billing) {
    const free = billing.plan?.code === "FREE";
    const [freeTrial, lastExpiredPaidAt] = await Promise.all([
      free
        ? getV1FreeTrialUsage(businessId).catch((error) => {
            console.error("[billing] free_trial_status_unavailable", {
              reason: error instanceof Error ? error.name : "UNKNOWN",
            });
            return null;
          })
        : Promise.resolve(null),
      free
        ? getLastExpiredPaidPeriodEnd(businessId).catch((error) => {
            console.error("[billing] last_paid_period_unavailable", {
              reason: error instanceof Error ? error.name : "UNKNOWN",
            });
            return null;
          })
        : Promise.resolve(null),
    ]);
    billingAlert = deriveHomeBillingAlert({
      snapshot: billing,
      freeTrial,
      lastExpiredPaidAt,
      timezone: business.timezone,
    });
  }
  let ownership: Awaited<ReturnType<typeof getHumanOwnershipSnapshot>> | null = null;
  try {
    ownership = await getHumanOwnershipSnapshot(businessId);
  } catch (error) {
    console.error("[ownership] overview_unavailable", {
      reason: error instanceof Error ? error.name : "UNKNOWN",
    });
  }
  let pulse: Awaited<ReturnType<typeof getPulseSnapshot>> | null = null;
  try {
    pulse = await getPulseSnapshot({
      businessId,
      timezone: business.timezone,
      period,
      maxReviews: 100,
    });
  } catch (error) {
    if (!isMissingObjectError(error)) {
      console.error("[pulse] overview_unavailable", {
        reason: error instanceof Error ? error.name : "UNKNOWN",
      });
    }
  }
  // Canonical live queue + usage + response-time numbers, shared with the
  // Inbox counts, billing page and admin (see canonical-metrics).
  let canonical: Awaited<ReturnType<typeof getCanonicalBusinessMetrics>> | null = null;
  try {
    const bounds = pulseBounds(period, business.timezone);
    canonical = await getCanonicalBusinessMetrics({
      businessId,
      periodStart: bounds.start,
      periodEnd: bounds.end,
    });
  } catch (error) {
    if (!isMissingObjectError(error)) {
      console.error("[metrics] canonical_unavailable", {
        reason: error instanceof Error ? error.name : "UNKNOWN",
      });
    }
  }
  const activeAgent = agents.find((a) => a.isActive);
  const activeKnowledge = knowledgeItems.filter((item) => item.isActive).length;
  const health = await getReceptionistOperationalHealth({
    businessId,
    businessName: business.name,
    autoReplyEnabled: Boolean(aiSetting?.autoReplyEnabled),
    hasActiveAgent: Boolean(activeAgent),
    hasActiveKnowledge: activeKnowledge > 0,
  });
  const status = deriveReceptionistStatus({ businessName: business.name, health });
  const recent: OverviewConversation[] = conversations.map((c) => ({
    conversationId: c.conversationId,
    contactDisplayName: c.contactDisplayName,
    contactPhoneNormalized: c.contactPhoneNormalized,
    lastMessagePreview: c.lastMessagePreview,
    lastMessageAtUtc: c.lastMessageAtUtc,
    unread: c.unread,
    statusLabel: c.hasOpenEscalation
      ? "متابعة مفتوحة"
      : c.aiMode === "HUMAN_PAUSED"
        ? "مع الفريق"
        : null,
    statusTone: c.hasOpenEscalation ? "attention" : "neutral",
  }));

  const agentName = activeAgent?.name?.trim() || "موظفك الذكي";
  const working = status.kind === "working";
  const periodWord = period === "month" ? "الشهر ده" : period === "yesterday" ? "إمبارح" : "النهارده";
  const dateLabel = new Intl.DateTimeFormat("ar-EG-u-nu-latn", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: business.timezone,
  }).format(new Date());
  const waiting = canonical?.needsReplyConversations ?? null;
  const incoming = pulse?.conversations ?? null;
  const aiHandled = canonical?.periodActivity.aiConversations ?? pulse?.aiConversations ?? null;
  const responseSample = canonical?.responseTime.sampleSize ?? 0;
  const num = (value: number | null) =>
    value == null ? "—" : value.toLocaleString("en-US");
  const headline = working ? `${agentName} بيرد على عملائك دلوقتي` : status.headline;
  const subline = working
    ? aiHandled != null && aiHandled > 0
      ? `رد على ${num(aiHandled)} محادثة ${periodWord}${
          responseSample > 0
            ? ` بوسيط رد ${formatResponseSeconds(canonical?.responseTime.medianSeconds)}`
            : ""
        }، وانت مش محتاج تفتح واتساب.`
      : "جاهز يستقبل رسائل عملائك على واتساب ويرد عليها، وانت مش محتاج تفتح واتساب."
    : status.detail;

  return (
    <div className="w-full pb-4">
      {/* ── The scene: robot at work, live pill, huge headline ── */}
      <section className="drvo-scene" aria-label="حالة الموظف الذكي">
        <BrandImage scene name="employeeAtWork" imgClassName="object-[center_26%] lg:object-[center_34%]" />
        <div className="relative z-10 mx-auto flex min-h-[37rem] w-full max-w-[1180px] flex-col px-5 pb-24 pt-24 sm:min-h-[41rem] sm:px-8">
          <ConnectionHealthStrip
            initialUiState={health.whatsappLiveState}
            initialInboundHealth={health.inboundHealth}
            initialInboundIssue={health.inboundIssue}
            status={status}
          />
          <header className="mt-auto min-w-0 max-w-3xl pt-16">
            <p className="w-fit rounded-full bg-black/40 px-3 py-1 text-sm font-extrabold text-[#9dffab] backdrop-blur-sm [text-shadow:0_1px_12px_rgb(0_0_0/0.8)]">
              {business.name} · {dateLabel}
            </p>
            <h1 className="drvo-hero-headline mt-3">{headline}</h1>
            <p className="mt-4 max-w-xl text-base leading-8 text-[#c9d4c9] [text-shadow:0_1px_14px_rgb(0_0_0/0.85)] sm:text-lg sm:leading-9">
              {subline}
            </p>
          </header>
        </div>
      </section>

      <div className="relative z-10 mx-auto w-full max-w-[1180px] px-5 sm:px-8">
        {/* ── Whoever waits on the owner: one amber glass strip ── */}
        <section aria-label="من ينتظر ردك" className="-mt-14">
          {waiting != null && waiting > 0 ? (
            <div className="drvo-waiting-strip flex flex-wrap items-center gap-x-5 gap-y-4 px-5 py-5 sm:px-7">
              <p className="drvo-big-number text-warning" aria-hidden="true">
                {num(waiting)}
              </p>
              <div className="min-w-0 flex-1">
                <h2 className="text-lg font-black sm:text-xl">
                  {waiting === 1
                    ? "عميل مستني ردك"
                    : `${num(waiting)} عملاء مستنيين ردك`}
                </h2>
                <p className="mt-1 text-sm leading-6 text-muted-foreground">
                  محتاج رد بشري دلوقتي — نفس رقم المحادثات.
                </p>
              </div>
              <Link
                href="/dashboard/inbox?filter=REVIEW"
                className="inline-flex min-h-12 shrink-0 items-center gap-1.5 rounded-full bg-[#ffc25e] px-6 py-3 text-sm font-black text-[#241a05] transition hover:brightness-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                رد عليهم
                <AppIcon name="arrow-left" className="h-4 w-4" />
              </Link>
            </div>
          ) : (
            <div className="drvo-glass-strong flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[1.375rem] px-5 py-4 shadow-md sm:px-7">
              <span
                aria-hidden="true"
                className={
                  waiting === 0
                    ? "drvo-live-dot"
                    : "h-2.5 w-2.5 shrink-0 rounded-full bg-warning shadow-[0_0_12px_var(--warning)]"
                }
              />
              <p className="min-w-0 flex-1 text-[15px] font-extrabold">
                {waiting === 0
                  ? "مفيش حد مستني ردك — الموظف متابع كل حاجة"
                  : "حالة اللي مستنيين ردك غير مؤكدة دلوقتي"}
              </p>
              <Link
                href="/dashboard/inbox"
                className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-sm font-black text-primary transition hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                المحادثات
                <AppIcon name="arrow-left" className="h-4 w-4" />
              </Link>
            </div>
          )}
        </section>

        {/* ── Three big numbers, nothing else ── */}
        <section
          aria-label={`أرقام ${periodWord}`}
          className="mt-9 grid grid-cols-3 gap-x-4 border-b border-[var(--hairline)] pb-8 sm:gap-x-8"
        >
          <div className="min-w-0">
            <p className="drvo-big-number">{num(incoming)}</p>
            <p className="mt-1.5 text-[13px] font-semibold text-muted-foreground">
              محادثة واردة {periodWord}
            </p>
          </div>
          <div className="min-w-0">
            <p className="drvo-big-number">{num(aiHandled)}</p>
            <p className="mt-1.5 text-[13px] font-semibold text-muted-foreground">
              رد عليها {agentName}
            </p>
          </div>
          <div className="min-w-0">
            <p className="drvo-big-number text-primary">
              {responseSample > 0
                ? formatResponseSeconds(canonical?.responseTime.medianSeconds)
                : "—"}
            </p>
            <p className="mt-1.5 text-[13px] font-semibold text-muted-foreground">
              وسيط زمن الرد
            </p>
          </div>
        </section>

        <div className="mt-10 space-y-10 sm:mt-12 sm:space-y-12">
          <BillingHealthNotice alert={billingAlert} />
          <PulseAutoRefresh activeAttentionCount={canonical?.needsReplyConversations ?? 0} />
          <PulseOverview
            data={pulse}
            canonical={canonical}
            selectedPeriod={period}
            businessName={business.name}
            businessId={businessId}
            allReviews={allReviews}
          />
          <LiveOwnership initial={ownership} businessId={businessId} />
          <section
            className="grid min-w-0 gap-10 lg:grid-cols-[minmax(0,1.5fr)_minmax(300px,.9fr)] lg:gap-14"
            aria-label="تفاصيل إضافية"
          >
            <RecentConversations
              conversations={recent}
              whatsappConnected={health.whatsappLiveState === "READY"}
            />
            <section aria-label="الموظف الذكي" className="drvo-flow-section min-w-0">
              <div className="drvo-scene rounded-[1.75rem] ring-1 ring-[var(--glass-border)]">
                <BrandImage
                  scene
                  name="ownerTeachesEmployee"
                  imgClassName="object-[center_30%]"
                />
                <div className="relative z-10 flex min-h-[19rem] flex-col justify-end p-6">
                  <p className="text-[13px] font-extrabold text-[#9dffab] [text-shadow:0_1px_12px_rgb(0_0_0/0.8)]">
                    الموظف الذكي
                  </p>
                  <h2 className="mt-1.5 font-display text-3xl font-extrabold [text-shadow:0_2px_20px_rgb(0_0_0/0.7)]">
                    {agentName}
                  </h2>
                  <p className="mt-1 text-[13px] font-semibold text-[#c9d4c9] [text-shadow:0_1px_12px_rgb(0_0_0/0.85)]">
                    {activeAgent?.roleTitle || "مساعد العملاء"} ·{" "}
                    {activeKnowledge.toLocaleString("en-US")} معلومة نشطة
                  </p>
                </div>
              </div>
              <p className="mt-5 text-sm leading-8 text-muted-foreground">
                {billingAlert &&
                ["subscription_inactive", "paid_expired", "free_trial_ended", "quota_exhausted"].includes(
                  billingAlert.kind,
                )
                  ? "الردود التلقائية الجديدة قد تتعطل بسبب الاشتراك أو حدود الاستخدام. راجع الباقة من التنبيه أعلى الصفحة."
                  : working
                    ? "جاهز للرد على العملاء بالمعلومات اللي اتعلمها."
                    : status.detail}
              </p>
              <Link
                href="/dashboard/agent"
                className="drvo-glass mt-5 inline-flex min-h-11 w-fit items-center gap-1.5 rounded-full px-5 text-sm font-black transition-colors hover:border-primary/40 hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                إدارة الموظف
                <AppIcon name="arrow-left" className="h-4 w-4" />
              </Link>
            </section>
          </section>
        </div>
      </div>
    </div>
  );
}
