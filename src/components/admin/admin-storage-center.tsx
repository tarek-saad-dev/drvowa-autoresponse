"use client";
import {useState,useRef,useId} from "react";
import type {StorageDirectoryItem} from "@/modules/platform-admin/storage-directory";
import type {getTenantStorageUsage} from "@/modules/messaging/tenant-storage-usage";
import {STORAGE_BUDGET_GIB,evaluateStorageBudget,projectStorageWithUploads} from "@/modules/messaging/storage-budget-policy";
type Usage=Awaited<ReturnType<typeof getTenantStorageUsage>>;
const states={AT_OR_ABOVE_LIMIT:"بلغ الميزانية أو تجاوزها",CRITICAL:"حرج — ٩٥٪ فأكثر",WARNING:"تنبيه — ٨٠٪ فأكثر",UNKNOWN:"الحجم غير مكتمل",BELOW_WARNING:"أقل من حد التنبيه"} as const;
const format=(n:number)=>n.toLocaleString("ar-EG");
const bytes=(n:number)=>n>=1024**3?(n/1024**3).toLocaleString("ar-EG",{maximumFractionDigits:2})+" GiB":(n/1024**2).toLocaleString("ar-EG",{maximumFractionDigits:2})+" MiB";
const control="min-h-11 rounded-xl border border-input bg-background px-3 text-sm";
const button="min-h-11 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50";
export function AdminStorageCenter({items}:{items:StorageDirectoryItem[]}){
 const [selected,setSelected]=useState<string|null>(null),[budgets,setBudgets]=useState<Record<string,number|null>>({});
 const item=items.find(x=>x.businessId===selected);
 return <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
  <section className="min-w-0 rounded-2xl border border-border bg-card p-4">
   <h2 className="font-bold">الأنشطة <span className="text-xs font-normal text-muted-foreground">· حتى ٢٥ نشاطًا في الصفحة</span></h2>
   <p className="mb-3 mt-1 text-xs text-muted-foreground">اختر نشاطًا لحساب استخدامه عند الطلب.</p>
   {!items.length&&<p className="p-4 text-sm text-muted-foreground">لا توجد نتائج مطابقة.</p>}
   <div className="divide-y divide-border">
    {items.map(x=><button type="button" key={x.businessId} aria-pressed={selected===x.businessId} onClick={()=>setSelected(x.businessId)} className={"flex w-full items-center justify-between gap-3 rounded-lg p-3 text-right hover:bg-surface "+(selected===x.businessId?"bg-surface ring-1 ring-primary":"")}>
      <span className="min-w-0"><span className="block break-words text-sm font-bold">{x.name}</span><span className="block break-all text-xs text-muted-foreground" dir="ltr">{x.slug}</span></span>
      <span className="shrink-0 text-xs text-muted-foreground" dir="ltr">{(Object.prototype.hasOwnProperty.call(budgets,x.businessId)?budgets[x.businessId]:x.budgetGiB)??"—"} {(Object.prototype.hasOwnProperty.call(budgets,x.businessId)?budgets[x.businessId]:x.budgetGiB)!=null?"GiB":""}</span>
    </button>)}
   </div>
  </section>
  {item?<StorageDetails key={item.businessId} item={item} onBudget={n=>setBudgets(prev=>({...prev,[item.businessId]:n}))}/>:<section className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">اختر النشاط لعرض تفاصيل التخزين. لا يتم حساب جميع العملاء تلقائيًا.</section>}
 </div>;
}
function StorageDetails({item,onBudget}:{item:StorageDirectoryItem;onBudget:(n:number|null)=>void}){
 const [usage,setUsage]=useState<Usage|null>(null),[budget,setBudget]=useState("none"),[reason,setReason]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState(""),[measured,setMeasured]=useState("");
 const pending=useRef(false);
 const budgetId=useId(),reasonId=useId();
 const url="/api/admin/subscriptions/"+encodeURIComponent(item.businessId)+"/storage-budget";
 async function load(){
  if(pending.current)return;pending.current=true;setBusy(true);setError("");setNotice("");
  try{
   const r=await fetch(url,{cache:"no-store"});if(!r.ok)throw Error(r.status===429?"تم تجاوز عدد المحاولات، أعد المحاولة بعد دقيقة.":"تعذر قراءة بيانات التخزين.");
   const data:Usage=await r.json();setUsage(data);setBudget(data.budgetGiB===null?"none":String(data.budgetGiB));setReason("");setMeasured(new Date().toLocaleTimeString("ar-EG"));onBudget(data.budgetGiB);
  }catch(e){setUsage(null);setError(e instanceof Error?e.message:"تعذر قراءة البيانات.");}finally{pending.current=false;setBusy(false);}
 }
 const value=budget==="none"?null:Number(budget);
 const dirty=usage!==null&&value!==usage.budgetGiB;
 async function save(){
  if(pending.current||!usage||!dirty||!reason.trim())return;
  if(!window.confirm("تغيير ميزانية التخزين الاسترشادية لنشاط "+item.name+"؟ لن يؤدي هذا إلى حذف بيانات أو تعطيل استقبال الميديا."))return;
  pending.current=true;setBusy(true);setError("");setNotice("");
  try{
   const r=await fetch(url,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({budgetGiB:value,expectedBudgetGiB:usage.budgetGiB,reason:reason.trim()})});
   if(r.status===409){setUsage(null);throw Error("تغيرت الميزانية من جلسة أخرى. اقرأ البيانات مجددًا.");}
   if(!r.ok)throw Error(r.status===429?"تم تجاوز عدد المحاولات، أعد المحاولة بعد دقيقة.":"تعذر تأكيد الحفظ. أعد قراءة البيانات قبل المحاولة.");
   const data:{budgetGiB:number|null;enforced:false}=await r.json();
   const assessment=data.budgetGiB===null?null:evaluateStorageBudget({textBytes:usage.textBytes,declaredMediaBytes:usage.declaredMediaBytes,mediaUnknownSizeRows:usage.mediaUnknownSizeRows,expiredTextBytes:0,expiredDeclaredMediaBytes:0,expiredMediaUnknownSizeRows:0},data.budgetGiB).current;
   const uploadProjection=projectStorageWithUploads({knownBytes:usage.knownBytes,reservedBytes:usage.uploadReservations.reservedBytes,mediaUnknownSizeRows:usage.mediaUnknownSizeRows,pendingPurgeRows:usage.pendingPurgeRows,budgetGiB:data.budgetGiB});
   setUsage({...usage,budgetGiB:data.budgetGiB,assessment,uploadProjection});setBudget(data.budgetGiB===null?"none":String(data.budgetGiB));onBudget(data.budgetGiB);setReason("");setNotice("تم حفظ الميزانية الاسترشادية. قراءة الاستخدام ما زالت من آخر قياس.");
  }catch(e){setUsage(null);setError(e instanceof Error?e.message:"تعذر تأكيد الحفظ.");}finally{pending.current=false;setBusy(false);}
 }
 return <section className="min-w-0 space-y-4 rounded-2xl border border-border bg-card p-4 sm:p-5">
  <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="break-words text-lg font-bold">{item.name}</h2><p className="text-xs text-muted-foreground">{measured&&usage?"آخر قراءة محلية: "+measured:"لم يتم قياس الاستهلاك بعد"}</p></div><button type="button" className={button} disabled={busy} onClick={()=>void load()}>{busy?"جارٍ التنفيذ…":usage?"تحديث القياس":"حساب الاستخدام"}</button></div>
  {error&&<p role="alert" className="rounded-lg bg-destructive-soft p-3 text-sm text-destructive">{error}</p>}
  {notice&&<p role="status" className="text-sm text-success">{notice}</p>}
  {usage&&<>
   {(usage.mediaUnknownSizeRows>0||usage.pendingPurgeRows>0||usage.checksumRecordedRows<usage.mediaRows||usage.uploadProjection.state==="AT_OR_ABOVE_LIMIT"||usage.uploadProjection.state==="CRITICAL"||usage.uploadProjection.state==="WARNING")&&<div role="status" className="space-y-2 rounded-xl border border-border p-4 text-sm leading-6"><h3 className="font-bold">ما يحتاج مراجعة</h3>
    {usage.mediaUnknownSizeRows>0&&<p>توجد {format(usage.mediaUnknownSizeRows)} مراجع بحجم غير معروف. لا تعتمد المساحة المتبقية قبل مراجعة القياس.</p>}
    {usage.pendingPurgeRows>0&&<p>توجد {format(usage.pendingPurgeRows)} ملفات معلقة للحذف. راجع حالة الطابور؛ لا تحذفها من هنا.</p>}
    {usage.checksumRecordedRows<usage.mediaRows&&<p>توجد {format(usage.mediaRows-usage.checksumRecordedRows)} مراجع بدون إثبات بصمة مكتمل. استخدم فحص سلامة الميديا عند الحاجة، دون تعديل البصمات تلقائيًا.</p>}
    {(usage.uploadProjection.state==="AT_OR_ABOVE_LIMIT"||usage.uploadProjection.state==="CRITICAL"||usage.uploadProjection.state==="WARNING")&&<p>الاستهلاك التقديري قريب من الميزانية أو تجاوزها. راجع الميزانية والاستخدام مع المسؤول، دون إيقاف الرسائل.</p>}
   </div>}
   <div className="rounded-xl bg-surface p-4">
    <p className="text-xs text-muted-foreground">المحتوى المسجل — ليس مساحة فعلية على القرص</p>
    <p className="mt-1 text-2xl font-bold tabular-nums" dir="ltr">{bytes(usage.knownBytes)} / {usage.budgetGiB===null?"—":usage.budgetGiB+" GiB"}</p>
    {usage.assessment?<><p className="mt-2 text-sm font-bold">{states[usage.assessment.state]}</p><div role="meter" aria-label="نسبة الاستخدام المسجل" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100,Math.round(usage.assessment.ratio*100))} className="mt-2 h-2 overflow-hidden rounded-full bg-secondary"><div className={"h-full rounded-full "+(usage.assessment.ratio>=.95?"bg-destructive":usage.assessment.ratio>=.8?"bg-warning":"bg-primary")} style={{width:Math.min(100,usage.assessment.ratio*100)+"%"}}/></div><p className="mt-2 text-xs" dir="ltr">{(usage.assessment.ratio*100).toFixed(1)}%</p></>:<p className="mt-2 text-xs text-muted-foreground">لا توجد ميزانية محددة — لا يعني ذلك مساحة غير محدودة.</p>}
   </div>
   <div className="space-y-2 rounded-xl border border-border p-3">
    <h3 className="text-sm font-bold">الرفع الجاري والميزانية المتوقعة</h3>
    <dl className="grid grid-cols-2 gap-3 text-sm">
     {[[ "عمليات رفع في هذه العملية",format(usage.uploadReservations.activeUploads)],["حجم محجوز مؤقتًا",bytes(usage.uploadReservations.reservedBytes)],["إجمالي تقديري مع الرفع",bytes(usage.uploadProjection.projectedKnownBytes)],["متبقي تقديري",usage.uploadProjection.estimatedHeadroomBytes===null?"غير محدد":bytes(usage.uploadProjection.estimatedHeadroomBytes)]].map(([label,v])=><div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 font-bold tabular-nums">{v}</dd></div>)}
    </dl>
    <p className="text-xs font-medium">{usage.uploadProjection.state==="UNCONFIGURED"?"لا توجد ميزانية":states[usage.uploadProjection.state]}</p>
    <p className="text-xs leading-6 text-muted-foreground">عينة من عملية التطبيق الحالية فقط، قد تتداخل مع ملفات سُجلت أثناء القياس. لا تمثل مساحة مضمونة أو حدًا إلزاميًا ولا تشمل عمليات أخرى. لا رفض تلقائي للرفع بسبب الميزانية.</p>
   </div>
   <dl className="grid grid-cols-2 gap-2 text-sm">
    {[["النصوص",bytes(usage.textBytes)],["الميديا المسجلة",bytes(usage.declaredMediaBytes)],["الرسائل",format(usage.messageRows)],["مراجع الميديا",format(usage.mediaRows)],["أحجام غير معروفة",format(usage.mediaUnknownSizeRows)],["ملفات معلقة للحذف",format(usage.pendingPurgeRows)],["مراجع لها بصمة مسجلة",format(usage.checksumRecordedRows)]].map(([label,v])=><div key={label} className="rounded-xl border border-border p-3"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 font-bold tabular-nums">{v}</dd></div>)}
   </dl>
   <p className="text-xs leading-6 text-muted-foreground">القياس يشمل محتوى واتساب المخفي المحتفظ به، وقد تتكرر مراجع الملفات. الأحجام المجهولة والملفات المعلقة ليست مساحة متاحة. البصمة المسجلة ليست تحققًا مباشرًا من الملف. لا يشمل القياس الفهارس أو النسخ الاحتياطية.</p>
   <div className="space-y-3 border-t border-border pt-4">
    <h3 className="font-bold">ميزانية استرشادية</h3>
    <div><label htmlFor={budgetId} className="block text-sm">الميزانية</label><select id={budgetId} className={control+" mt-1 block w-full"} value={budget} disabled={busy} onChange={e=>setBudget(e.target.value)}><option value="none">غير محددة</option>{STORAGE_BUDGET_GIB.map(n=><option key={n} value={n}>{n} GiB</option>)}</select></div>
    <div><label htmlFor={reasonId} className="block text-sm">سبب التعديل</label><textarea id={reasonId} rows={2} maxLength={500} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)} className={control+" mt-1 w-full py-2"} placeholder="يتم حفظ السبب في سجل التدقيق"/></div>
    <button type="button" className={button} onClick={()=>void save()} disabled={busy||!dirty||!reason.trim()}>حفظ الميزانية</button>
   </div>
  </>}
 </section>;
}
