"use client";
import {useRef,useState} from "react";
import type {inspectInfrastructureStorage,inspectInfrastructureMedia} from "@/modules/platform-admin/infrastructure-storage-health";
type Health=Awaited<ReturnType<typeof inspectInfrastructureStorage>>;
type Media=Awaited<ReturnType<typeof inspectInfrastructureMedia>>;
const size=(n:number|null|undefined)=>n==null?"غير متاح":n>=1024?(n/1024).toLocaleString("ar-EG",{maximumFractionDigits:2})+" GiB":n.toLocaleString("ar-EG",{maximumFractionDigits:2})+" MiB";
const number=(n:number)=>n.toLocaleString("ar-EG");
const age=(n:number|null|undefined)=>n==null||n<0?"غير متاح":n>=1440?(n/1440).toLocaleString("ar-EG",{maximumFractionDigits:1})+" يوم":number(n)+" دقيقة";
const status={CRITICAL:"يحتاج تدخلًا",WARNING:"تنبيه",UNKNOWN:"غير محسوم",METADATA_OK:"المؤشرات المتاحة سليمة"};
const issueLabels:Record<string,string>={SQL_CAPACITY_UNAVAILABLE:"بيانات حجم SQL غير متاحة",EXPRESS_LIMIT_UNVERIFIED:"حد إصدار Express غير مؤكد",EXPRESS_CAPACITY_CRITICAL:"اقتراب قاعدة البيانات من الحد الأقصى",EXPRESS_CAPACITY_WARNING:"ارتفاع استهلاك مساحة Express",LOG_BACKUP_REQUIRED:"SQL يحتاج نسخة من سجل العمليات",BACKUP_METADATA_UNAVAILABLE:"بيانات النسخ الاحتياطية غير متاحة",FULL_BACKUP_MISSING_OR_STALE:"النسخة الكاملة قديمة أو مفقودة",LOG_BACKUP_MISSING_OR_STALE:"نسخة سجل العمليات قديمة أو مفقودة",LOG_BACKUP_RPO_WARNING:"تأخر نسخة سجل العمليات",LOCAL_DISK_UNAVAILABLE:"مساحة قرص التطبيق غير متاحة",LOCAL_DISK_CRITICAL:"المساحة المتبقية على قرص التطبيق حرجة",LOCAL_DISK_WARNING:"انخفاض مساحة قرص التطبيق",RETENTION_METADATA_UNAVAILABLE:"حالة الاحتفاظ غير متاحة",AUTOMATIC_RETENTION_UNAVAILABLE:"عامل الاحتفاظ أو مسار الميديا غير مفعّل",RETENTION_NOT_CONFIGURED_FOR_ALL:"الاحتفاظ التلقائي غير معد لكل الأنشطة"};
function Disk({label,disk}:{label:string;disk:Health["disk"]}){
 const pct=disk?Math.max(0,Math.min(100,100*disk.availableMiB/disk.totalMiB)):null;
 return <div className="rounded-xl border border-border p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="mt-1 text-lg font-bold" dir="ltr">{disk?size(disk.availableMiB)+" / "+size(disk.totalMiB):"—"}</p>
 {pct!==null&&<><div role="meter" aria-label={label+" — المساحة المتبقية"} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} className="mt-2 h-2 overflow-hidden rounded-full bg-secondary"><div className={"h-full "+(pct<10||disk!.availableMiB<5120?"bg-destructive":pct<25||disk!.availableMiB<20480?"bg-warning":"bg-primary")} style={{width:pct+"%"}}/></div><p className="mt-1 text-xs">{pct.toFixed(1)}% متاح</p></>}
 </div>;
}
export function AdminInfrastructureHealth(){
 const [health,setHealth]=useState<Health|null>(null),[media,setMedia]=useState<Media|null>(null),[busy,setBusy]=useState<"metadata"|"media"|null>(null),[error,setError]=useState("");
 const pending=useRef(false);
 async function load(kind:"metadata"|"media"){
  if(pending.current)return;pending.current=true;setBusy(kind);setError("");
  try{
   const r=await fetch("/api/admin/storage/health?kind="+kind,{cache:"no-store"});
   if(!r.ok)throw Error(r.status===429?"يمكن إجراء كل نوع من الفحص مرة واحدة في الدقيقة.":r.status===409?"هناك فحص قيد التنفيذ.":"تعذر إجراء الفحص.");
   if(kind==="metadata")setHealth(await r.json());else setMedia(await r.json());
  }catch(e){if(kind==="metadata")setHealth(null);else setMedia(null);setError(e instanceof Error?e.message:"الفحص غير متاح.");}
  finally{pending.current=false;setBusy(null);}
 }
 return <section className="space-y-4 rounded-2xl border border-border bg-card p-4 sm:p-5">
  <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-lg font-bold">صحة البنية التحتية</h2><p className="mt-1 text-xs text-muted-foreground">فحص عند الطلب فقط، لا يقوم بتعديل البيانات أو حذف الملفات.</p></div>
   <div className="flex flex-wrap gap-2">{(["metadata","media"] as const).map(kind=><button key={kind} type="button" disabled={busy!==null} onClick={()=>void load(kind)} className="min-h-10 rounded-lg border border-input px-3 text-sm font-bold hover:bg-surface disabled:opacity-50">{busy===kind?"جارٍ الفحص…":kind==="metadata"?"فحص صحة التخزين":"فحص عينة الميديا"}</button>)}</div>
  </div>
  {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
  {health&&<div className="space-y-3">
   <div className="flex flex-wrap justify-between gap-2"><p className="text-sm font-bold">{status[health.status]}</p><time className="text-xs text-muted-foreground" dateTime={health.sampledAtUtc}>{new Date(health.sampledAtUtc).toLocaleString("ar-EG")}</time></div>
   <div className="grid gap-2 sm:grid-cols-2"><Disk label="قرص التطبيق — متاح / إجمالي" disk={health.disk}/><Disk label="قرص الميديا — متاح / إجمالي" disk={health.mediaDisk}/></div>
   <dl className="grid gap-2 sm:grid-cols-3">
    {[["مساحة بيانات SQL المخصصة",size(health.engine?.dataAllocatedMiB)],["مساحة بيانات SQL المستخدمة",size(health.engine?.dataUsedMiB)],["سجل العمليات المخصص",size(health.engine?.logAllocatedMiB)],["آخر نسخة SQL كاملة",age(health.backup?.fullAgeMinutes)],["آخر نسخة سجل العمليات",age(health.backup?.logAgeMinutes)],["نموذج الاستعادة",health.engine?.recovery??"غير متاح"]].map(([label,value])=><div key={label} className="rounded-xl bg-surface p-3"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 font-bold" dir="auto">{value}</dd></div>)}
   </dl>
   {health.engine&&<p className="text-xs text-muted-foreground" dir="ltr">{health.engine.edition} · SQL major {health.engine.major} · log reuse: {health.engine.logReuseWait}</p>}
   {health.issues.length>0&&<ul className="space-y-1 text-sm">{health.issues.map(issue=><li key={issue.code} className={issue.severity==="CRITICAL"?"text-destructive":"text-muted-foreground"}>{issueLabels[issue.code]??issue.code}</li>)}</ul>}
   <p className="text-xs leading-6 text-muted-foreground">بيانات النسخ من سجل SQL فقط؛ لا تثبت إمكانية الاستعادة أو وجود نسخة خارجية. مساحة قرص التطبيق والميديا قد تكون نفس القرص ولا تُجمع. حجم SQL المخصص ليس مساحة مستخدمة فعلًا.</p>
  </div>}
  {media&&<div className="space-y-3 border-t border-border pt-3">
   <div className="flex flex-wrap justify-between gap-2"><h3 className="font-bold">عينة الميديا — {media.status==="PARTIAL"?"جزئية":media.status==="UNAVAILABLE"?"غير متاحة":"عينة مفحوصة"}</h3><time dateTime={media.sampledAtUtc} className="text-xs text-muted-foreground">{new Date(media.sampledAtUtc).toLocaleString("ar-EG")}</time></div>
   {media.inventory&&media.inventory.rootState==="AVAILABLE"&&<dl className="grid gap-2 sm:grid-cols-3">
    {[["مراجع مفحوصة",number(media.inventory.referenceRows)],["ملفات منشورة في العينة",number(media.inventory.publishedFiles)],["حجم الملفات في العينة",size(media.inventory.publishedBytes/1048576)],["مراجع بلا ملف",number(media.inventory.missingReferences)],["ملفات بلا مرجع في الفحص",number(media.inventory.unreferencedFiles)],["عدم تطابق الحجم",number(media.inventory.sizeMismatchReferences)],["مراجع غير آمنة / غير صالحة",number(media.inventory.unsafeReferences+media.inventory.invalidReferences)],["مجلدات رفع قديمة",number(media.inventory.olderStageDirectories)],["عناصر غير مقروءة",number(media.inventory.unreadableEntries+media.inventory.unreadableReferences)]].map(([label,value])=><div key={label} className="rounded-xl border border-border p-3"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 font-bold">{value}</dd></div>)}
   </dl>}
   <p className="text-xs leading-6 text-muted-foreground">حد الفحص {media.sampleLimit} مرجع و{media.sampleLimit} عنصر في الدليل. ليس جردًا شاملًا أو دليلًا على صلاحية الحذف؛ قد يتغير التخزين أثناء الفحص. لا تُقرأ محتويات الملفات ولا يتم حذفها.</p>
  </div>}
 </section>;
}
