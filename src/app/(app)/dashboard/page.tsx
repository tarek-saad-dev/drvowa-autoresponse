import Link from "next/link";
import { redirect } from "next/navigation";
import { ConnectionHealthStrip } from "@/components/dashboard/overview/connection-health-strip";
import { BillingHealthNotice } from "@/components/dashboard/overview/billing-health-notice";
import { deriveHomeBillingAlert } from "@/lib/dashboard/billing-alert";
import { getBillingOverview, getLastExpiredPaidPeriodEnd } from "@/modules/billing/service";
import { getV1FreeTrialUsage } from "@/modules/pricing/free-trial-usage";
import { RecentConversations, type OverviewConversation } from "@/components/dashboard/overview/recent-conversations";
import { PulseOverview } from "@/components/dashboard/pulse/pulse-overview";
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
import type { PulsePeriod } from "@/modules/pulse/time";

const panel="min-w-0 rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-6";
export default async function DashboardOverviewPage({searchParams}:{
 searchParams:Promise<{period?:string;view?:string}>;
}) {
 const params=await searchParams;
 const period:PulsePeriod=params.period==="today"?"today":params.period==="yesterday"?"yesterday":"month";
 const allReviews=params.view==="reviews";
 const user=await requireAuthenticatedUser();
 const businessId=await resolveActiveBusiness(user.userId,user.activeBusinessId);
 if(!businessId)redirect("/onboarding");
 const [business,agents,knowledgeItems,aiSetting,conversations,billing]=await Promise.all([
  getBusinessById({businessId}),listAgents({businessId}),listItems({businessId}),
  getWhatsAppAiSetting({businessId}),listInboxConversations({businessId,limit:5}),
  getBillingOverview({businessId}).catch(error=>{
   console.error("[billing] overview_unavailable",{reason:error instanceof Error?error.name:"UNKNOWN"});
   return null;
  }),
 ]);
 let billingAlert:ReturnType<typeof deriveHomeBillingAlert>=null;
 if(billing){
  const free=billing.plan?.code==="FREE";
  const [freeTrial,lastExpiredPaidAt]=await Promise.all([
   free?getV1FreeTrialUsage(businessId).catch(error=>{
    console.error("[billing] free_trial_status_unavailable",{reason:error instanceof Error?error.name:"UNKNOWN"});
    return null;
   }):Promise.resolve(null),
   free?getLastExpiredPaidPeriodEnd(businessId).catch(error=>{
    console.error("[billing] last_paid_period_unavailable",{reason:error instanceof Error?error.name:"UNKNOWN"});
    return null;
   }):Promise.resolve(null),
  ]);
  billingAlert=deriveHomeBillingAlert({
   snapshot:billing,freeTrial,lastExpiredPaidAt,timezone:business.timezone,
  });
 }
 let ownership:Awaited<ReturnType<typeof getHumanOwnershipSnapshot>>|null=null;
 try { ownership=await getHumanOwnershipSnapshot(businessId); }
 catch(error) { console.error("[ownership] overview_unavailable",{reason:error instanceof Error?error.name:"UNKNOWN"}); }
 let pulse:Awaited<ReturnType<typeof getPulseSnapshot>>|null=null;
 try{
  pulse=await getPulseSnapshot({businessId,timezone:business.timezone,period,maxReviews:100});
 }catch(error){
  if(!isMissingObjectError(error))console.error("[pulse] overview_unavailable",{reason:error instanceof Error?error.name:"UNKNOWN"});
 }
 const activeAgent=agents.find(a=>a.isActive);
 const activeKnowledge=knowledgeItems.filter(item=>item.isActive).length;
 const health=await getReceptionistOperationalHealth({
  businessId,businessName:business.name,autoReplyEnabled:Boolean(aiSetting?.autoReplyEnabled),
  hasActiveAgent:Boolean(activeAgent),hasActiveKnowledge:activeKnowledge>0,
 });
 const status=deriveReceptionistStatus({businessName:business.name,health});
 const recent:OverviewConversation[]=conversations.map(c=>({
  conversationId:c.conversationId,contactDisplayName:c.contactDisplayName,
  contactPhoneNormalized:c.contactPhoneNormalized,lastMessagePreview:c.lastMessagePreview,
  lastMessageAtUtc:c.lastMessageAtUtc,unread:c.unread,
  statusLabel:c.hasOpenEscalation?"متابعة مفتوحة":c.aiMode==="HUMAN_PAUSED"?"مع الفريق":null,
  statusTone:c.hasOpenEscalation?"attention":"neutral",
 }));
 return <div className="mx-auto w-full max-w-[1360px] space-y-4 pb-6 sm:space-y-5">
  <BillingHealthNotice alert={billingAlert}/>
  <ConnectionHealthStrip initialUiState={health.whatsappLiveState}
   initialInboundHealth={health.inboundHealth} initialInboundIssue={health.inboundIssue} status={status}/>
  <PulseAutoRefresh activeAttentionCount={(pulse?.needsAttentionFollowups??0)+(pulse?.pendingSignals??0)}/>
  <PulseOverview data={pulse} selectedPeriod={period} businessName={business.name} businessId={businessId} allReviews={allReviews}/>
  <LiveOwnership initial={ownership} businessId={businessId}/>
  <section className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(290px,.8fr)]" aria-label="تفاصيل إضافية">
   <RecentConversations conversations={recent} whatsappConnected={health.whatsappLiveState==="READY"}/>
   <div className={panel+" flex flex-col"}>
    <div className="flex items-center justify-between gap-2">
     <h2 className="font-display text-lg font-bold">الموظف الذكي</h2>
    </div>
    <p className="mt-5 text-base font-bold">{activeAgent?.name||"موظفك الذكي"}</p>
    <p className="mt-1 text-xs text-muted-foreground">{activeAgent?.roleTitle||"مساعد العملاء"} • {activeKnowledge.toLocaleString("en-US")} معلومة نشطة</p>
    <p className="mt-4 text-xs leading-6 text-muted-foreground">{billingAlert && ["subscription_inactive","paid_expired","free_trial_ended","quota_exhausted"].includes(billingAlert.kind)
      ?"الردود التلقائية الجديدة قد تتعطل بسبب الاشتراك أو حدود الاستخدام. راجع الباقة من التنبيه أعلى الصفحة."
      :status.kind==="working"?"جاهز للرد على العملاء بالمعلومات اللي اتعلمها.":status.detail}</p>
    <Link href="/dashboard/agent" className="mt-auto flex min-h-11 items-center justify-center rounded-xl bg-primary px-4 py-3 text-center text-xs font-bold text-primary-foreground transition-[background-color,transform] duration-150 [transition-timing-function:var(--ease-out)] hover:bg-primary-hover active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none motion-reduce:active:scale-100">إدارة الموظف</Link>
   </div>
  </section>
 </div>;
}
