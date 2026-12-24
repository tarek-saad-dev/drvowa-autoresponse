import Link from "next/link";
import { PulseReviewCenter } from "./review-center";
import { PulseSummaryChat } from "./pulse-summary-chat";
import { AppIcon } from "@/components/ui/app-icon";
import { FlowSection, FlowStat } from "@/components/ui/flow";
import type { PulseSnapshot } from "@/modules/pulse/report";
import type { PulsePeriod } from "@/modules/pulse/time";
import type { CanonicalBusinessMetrics } from "@/modules/metrics/canonical-metrics";

function periodHref(period:"today"|"yesterday"|"month"){return "/dashboard?period="+period;}
export function formatResponseSeconds(seconds:number|null|undefined):string {
 if(seconds==null||!Number.isFinite(seconds))return "—";
 if(seconds<60)return Math.round(seconds).toLocaleString("en-US")+" ثانية";
 const minutes=seconds/60;
 return (minutes<10?minutes.toFixed(1):String(Math.round(minutes)))+" دقيقة";
}
const num=(value:number|string)=>typeof value==="number"?value.toLocaleString("en-US"):value;

export function PulseOverview({data,canonical=null,businessName,businessId,selectedPeriod,allReviews=false}:{data:PulseSnapshot|null;canonical?:CanonicalBusinessMetrics|null;businessName:string;businessId:string;selectedPeriod?:PulsePeriod;allReviews?:boolean}) {
 const period=selectedPeriod??data?.period??"today",monthly=period==="month",yesterday=period==="yesterday";
 const periodLabel=monthly?"الشهر الحالي":yesterday?"أمس":"اليوم";
 // Queue numbers are LIVE canonical numbers (same as Inbox/admin), never
 // period-filtered: a stuck case must not vanish when the month changes.
 const actionable=canonical?.needsReplyConversations;
 const maxTopic=data?.categories[0],totalTopics=(data?.categories??[]).reduce((s,t)=>s+t.conversations,0);
 return <div className="space-y-10 sm:space-y-12" dir="rtl">
  <nav aria-label="الفترة" className="flex max-w-full flex-wrap gap-x-6 gap-y-2">
    {([["today","ملخص اليوم"],["yesterday","أمس"],["month","ملخص الشهر"]] as const).map(([choice,label])=>(
     <Link key={choice} aria-current={period===choice?"page":undefined} href={periodHref(choice)}
      className={"relative min-h-11 py-2.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring "+(period===choice?"font-black text-foreground after:absolute after:inset-x-0 after:bottom-1 after:h-[3px] after:rounded-full after:bg-primary":"font-semibold text-muted-foreground hover:text-foreground")}>
      {label}
     </Link>
    ))}
  </nav>

  {/* Details behind the three big numbers above — never a repeat of
      them or of the waiting strip: open escalations (live), inbound
      message volume, and the average behind the median response time. */}
  <section aria-label={"تفاصيل "+periodLabel} className="grid grid-cols-1 gap-y-6 border-y border-[var(--hairline)] py-6 sm:grid-cols-3 [&>*+*]:border-s [&>*+*]:border-[var(--hairline)] max-sm:[&>*]:border-s-0 max-sm:[&>*]:ps-0">
   <FlowStat label="تصعيدات مفتوحة الآن" value={num(canonical?.openEscalations??"—")} hint="تصعيد غير منتهي حاليًا، بغض النظر عن الفترة" attention={(canonical?.openEscalations??0)>0}/>
   <FlowStat label={"رسائل واردة خلال "+periodLabel} value={num(data?.messages??"—")} hint="كل رسائل العملاء الواردة، مش عدد المحادثات"/>
   <FlowStat label="متوسط زمن رد الموظف الذكي" value={canonical?.responseTime.sampleSize?formatResponseSeconds(canonical.responseTime.averageSeconds):"—"}
    hint={canonical?.responseTime.sampleSize?"المتوسط خلال الفترة من "+canonical.responseTime.sampleSize.toLocaleString("en-US")+" رد — والوسيط فوق":"لا توجد ردود AI مرسلة في الفترة لحساب زمن الرد"}/>
  </section>

  {canonical?<FlowSection title="الاستخدام والباقة" description="أرقام الباقة هي نفسها اللي في صفحة الاشتراك، من مصدر واحد.">
   <div className="grid grid-cols-1 gap-y-6 sm:grid-cols-3 [&>*+*]:border-s [&>*+*]:border-border/60 max-sm:[&>*]:border-s-0 max-sm:[&>*]:ps-0">
    <FlowStat label="ردود AI مرسلة خلال الفترة" value={num(canonical.periodActivity.aiRepliesSent)} hint="رسائل AI محفوظة أُرسلت في الفترة المختارة"/>
    <FlowStat label="ردود AI — عداد الباقة" value={num(canonical.usage.aiReplies)} hint="استهلاك الشهر الحالي، نفس رقم صفحة الاشتراك"/>
    <FlowStat label="صادر واتساب — عداد الباقة" value={num(canonical.usage.whatsappOutbound)} hint="يشمل AI واليدوي والحملات ورموز التحقق، نفس رقم صفحة الاشتراك"/>
   </div>
  </FlowSection>:null}

  <div className="grid min-w-0 gap-10 lg:grid-cols-[minmax(0,1.55fr)_minmax(280px,.85fr)] lg:gap-14">
   <PulseReviewCenter data={data} businessId={businessId} periodLabel={periodLabel} allReviews={allReviews} liveNeedsReply={actionable}/>
   <div className="min-w-0 space-y-10">
    <FlowSection title="العملاء بيسألوا عن إيه؟" description="عدد المحادثات المصنفة لكل موضوع خلال الفترة">
     {data?.categories.length?<div className="space-y-4">
      {data.categories.slice(0,5).map(c=><div key={c.intent}>
       <div className="mb-1.5 flex items-center justify-between gap-2 text-[13px]">
        <span className="font-bold">{c.label}</span><span className="tabular-nums text-muted-foreground">{c.conversations.toLocaleString("en-US")}</span>
       </div>
       <div className="h-1 overflow-hidden rounded-full bg-surface">
        <div className="h-full rounded-full bg-primary" style={{width:Math.max(3,Math.round(100*c.conversations/Math.max(1,maxTopic?.conversations??1)))+"%"}}/>
       </div>
      </div>)}
     </div>:<p className="text-sm leading-7 text-muted-foreground">لسه مفيش مواضيع متصنفة للفترة دي.</p>}
     {totalTopics>0?<p className="mt-4 text-[11px] leading-5 text-muted-foreground">المحادثة ممكن تدخل في أكتر من موضوع، فمجموع الصفوف مش بالضرورة يساوي إجمالي المحادثات.</p>:null}
    </FlowSection>
    <FlowSection title="فرصة تحسين">
     {maxTopic && maxTopic.conversations>=3?
      <>
       <p className="text-sm leading-8">موضوع <strong>{maxTopic.label}</strong> ظهر في {maxTopic.conversations} محادثات مصنفة خلال الفترة.</p>
       <p className="mt-2 text-[13px] leading-7 text-muted-foreground">اقتراح: راجع إجابات الموظف الذكي عن الموضوع ده، واتأكد إن المعلومات محدثة. ده مؤشر اهتمام مش إثبات وجود مشكلة.</p>
       <Link href="/dashboard/agent" className="mt-3 inline-flex min-h-10 items-center gap-1.5 text-sm font-black text-primary hover:underline">
        راجع معلومات الموظف
        <AppIcon name="arrow-left" className="h-4 w-4" />
       </Link>
      </>:<p className="text-sm leading-8 text-muted-foreground">هنعرض فرصة تحسين لما يظهر نمط متكرر بدليل كافٍ في الرسائل المصنفة، بدل توصيات من غير أساس.</p>}
    </FlowSection>
   </div>
  </div>
  <PulseSummaryChat data={data} period={period} businessName={businessName}/>
 </div>;
}
