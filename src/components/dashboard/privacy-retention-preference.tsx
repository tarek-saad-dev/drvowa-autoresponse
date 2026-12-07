"use client";
import {useEffect,useState} from "react";
import {Button} from "@/components/ui/button";
import type {RetentionPlanPreview} from "@/modules/messaging/privacy-center-service";
import {evaluateStorageBudget,STORAGE_BUDGET_GIB} from "@/modules/messaging/storage-budget-policy";
const url="/api/channels/whatsapp/privacy/retention";
type Settings={days:number|null;automatic:boolean;available:boolean;enabledAt:string|null;lastAttemptAt:string|null;preview:{candidates:number;eligible:number}|null};
const fmt=(n:number)=>n.toLocaleString("ar-EG");
const mib=(n:number)=>(n/1048576).toLocaleString("ar-EG",{maximumFractionDigits:2})+" MiB";
const budgetState={AT_OR_ABOVE_LIMIT:"بلغ الحد المقترح أو تجاوزه",CRITICAL:"تجاوز ٩٥٪",WARNING:"تجاوز ٨٠٪",UNKNOWN:"غير محسوم — توجد أحجام غير معروفة",BELOW_WARNING:"أقل من حد التنبيه حسب الأحجام المسجلة"} as const;
function StorageBudgetPreview({preview}:{preview:RetentionPlanPreview}){
 const [budget,setBudget]=useState(10);
 // Reuse the existing preview result: no polling, request or additional scan.
 let result:ReturnType<typeof evaluateStorageBudget>;
 try{result=evaluateStorageBudget({
  textBytes:preview.textBytes,declaredMediaBytes:preview.declaredMediaBytes,mediaUnknownSizeRows:preview.mediaUnknownSizeRows,
  expiredTextBytes:preview.expiredTextBytes,expiredDeclaredMediaBytes:preview.expiredDeclaredMediaBytes,
  expiredMediaUnknownSizeRows:preview.expiredMediaUnknownSizeRows,
 },budget);}catch{return <p className="text-xs text-muted-foreground">بيانات الاستهلاك غير متاحة للتقدير.</p>;}
 const gib=(n:number)=>(n/1024**3).toLocaleString("ar-EG",{maximumFractionDigits:3})+" GiB";
 return <div className="space-y-3 rounded-lg border border-border p-3">
  <h4 className="text-sm font-bold">تقدير استهلاك التخزين</h4>
  <p className="text-xs text-muted-foreground">اختبر ميزانية تخزين افتراضية. ليست حصة اشتراك فعلية ولا تفرض حدًا على الاستخدام.</p>
  <label className="block text-xs">ميزانية افتراضية<select aria-label="ميزانية تخزين افتراضية" value={budget} onChange={e=>setBudget(Number(e.target.value))} className="mt-1 block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm">{STORAGE_BUDGET_GIB.map(n=><option key={n} value={n}>{n} GiB</option>)}</select></label>
  <div className="grid gap-2 sm:grid-cols-2">
   <div className="rounded-lg bg-surface p-3 text-xs"><p className="font-bold">المحتوى المسجل حاليًا</p><p className="text-lg font-bold" dir="ltr">{gib(result.current.knownBytes)}</p><p>{budgetState[result.current.state]}</p><p>النصوص: {mib(preview.textBytes)} — الميديا: {mib(preview.declaredMediaBytes)}</p></div>
   <div className="rounded-lg bg-surface p-3 text-xs"><p className="font-bold">بعد الاحتفاظ المقترح (افتراضي)</p><p className="text-lg font-bold" dir="ltr">{gib(result.hypothetical.knownBytes)}</p><p>{budgetState[result.hypothetical.state]}</p></div>
  </div>
  <div role="meter" aria-label="نسبة الاستهلاك المسجل من الميزانية الافتراضية" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100,Math.round(result.current.ratio*100))} className="h-2 overflow-hidden rounded-full bg-secondary"><div className="h-full rounded-full bg-primary" style={{width:Math.min(100,result.current.ratio*100)+"%"}}/></div>
  <p className="text-xs text-muted-foreground">الأحجام المسجلة تمثل حدًا أدنى تقديريًا للمحتوى، ولا تشمل الفهارس أو سجلات العمليات أو النسخ الاحتياطية أو الملفات غير المرتبطة. {preview.mediaUnknownSizeRows>0&&fmt(preview.mediaUnknownSizeRows)+" مرجع ميديا بحجم غير معروف. "}النتيجة الافتراضية لا تعني أهلية الحذف أو توفير المساحة فعليًا.</p>
 </div>;
}
function RetentionPreview(){
 const [textDays,setTextDays]=useState(90),[mediaDays,setMediaDays]=useState(30);
 const [preview,setPreview]=useState<RetentionPlanPreview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(false);
 async function check(){
  if(busy)return;setBusy(true);setError(false);setPreview(null);
  try{
   const r=await fetch(url+"?previewTextDays="+textDays+"&previewMediaDays="+mediaDays,{cache:"no-store"});
   if(!r.ok)throw Error();setPreview(await r.json());
  }catch{setError(true);}finally{setBusy(false);}
 }
 return <div className="space-y-3 rounded-xl border border-border p-3">
  <h3 className="text-sm font-bold">تخطيط مساحة التخزين — معاينة فقط</h3>
  <p className="text-xs text-muted-foreground">جرّب مدة مستقلة لنصوص الرسائل وملفات الميديا. الاختيار لا يحفظ سياسة ولا يحذف أي محتوى ولا يغير الإعدادات الحالية.</p>
  <div className="grid gap-3 sm:grid-cols-2">
   <label className="space-y-1 text-xs"><span>الاحتفاظ بنصوص الرسائل</span><select aria-label="معاينة مدة النصوص" disabled={busy} value={textDays} onChange={e=>{setTextDays(Number(e.target.value));setPreview(null);setError(false);}} className="block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm">{[7,30,90,180,365].map(d=><option key={d} value={d}>{d} يوم</option>)}</select></label>
   <label className="space-y-1 text-xs"><span>الاحتفاظ بالميديا</span><select aria-label="معاينة مدة الميديا" disabled={busy} value={mediaDays} onChange={e=>{setMediaDays(Number(e.target.value));setPreview(null);setError(false);}} className="block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm">{[7,30,90,180,365].map(d=><option key={d} value={d}>{d} يوم</option>)}</select></label>
  </div>
  <Button size="sm" variant="outline" disabled={busy} onClick={()=>void check()}>{busy?"جاري الحساب…":"معاينة التأثير"}</Button>
  {preview&&<div role="status" className="grid gap-2 text-xs sm:grid-cols-2">
   <div className="rounded-lg bg-surface p-3"><p className="font-bold">النصوص الأقدم من {fmt(preview.textDays)} يوم</p><p>{fmt(preview.expiredTextRows)} من {fmt(preview.textRows)} سجل بنص محفوظ</p><p className="text-muted-foreground">حجم النصوص: {mib(preview.expiredTextBytes)}</p></div>
   <div className="rounded-lg bg-surface p-3"><p className="font-bold">الميديا الأقدم من {fmt(preview.mediaDays)} يوم</p><p>{fmt(preview.expiredMediaRows)} من {fmt(preview.mediaRows)} مرجع ميديا</p><p className="text-muted-foreground">الحجم المسجل: {mib(preview.expiredDeclaredMediaBytes)}</p>{preview.expiredMediaUnknownSizeRows>0&&<p>{fmt(preview.expiredMediaUnknownSizeRows)} مرجع بحجم غير معروف</p>}</div>
   <p className="text-muted-foreground sm:col-span-2">إجمالي سجلات الرسائل غير الممحوة: {fmt(preview.totalRows)}. تشمل المعاينة البيانات المخفية، وتعتمد للرسائل التاريخية على تاريخها الأصلي إن كان متاحًا وغير لاحق لتاريخ التخزين. {preview.historicalFallbackRows>0&&"تم استخدام تاريخ التخزين بدل التاريخ الأصلي لـ "+fmt(preview.historicalFallbackRows)+" سجل تاريخي. "}الأرقام لا تعني مساحة فعلية ستتحرر، ولا تحدد أهلية الحذف أو سلامة النسخ الاحتياطية.</p>
  </div>}
  {preview&&<StorageBudgetPreview preview={preview}/>}
  {error&&<p role="alert" className="text-xs text-destructive">تعذر حساب المعاينة. حاول مرة أخرى لاحقًا.</p>}
 </div>;
}
export function PrivacyRetentionPreference(){
 const [value,setValue]=useState("none"),[automatic,setAutomatic]=useState(false),[confirmed,setConfirmed]=useState(false),[saved,setSaved]=useState<Settings|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(false),[success,setSuccess]=useState(false);
 function apply(d:Settings){setSaved(d);setValue(d.days===null?"none":String(d.days));setAutomatic(d.automatic);setConfirmed(false);}
 useEffect(()=>{let active=true;fetch(url,{cache:"no-store"}).then(async r=>{if(!r.ok)throw Error();const d=await r.json();if(active)apply(d);}).catch(()=>{if(active)setError(true);});return()=>{active=false;};},[]);
 const dirty=Boolean(saved&&(value!==(saved.days===null?"none":String(saved.days))||automatic!==saved.automatic));
 async function save(){if(!dirty||busy||(automatic&&!confirmed))return;setBusy(true);setError(false);setSuccess(false);try{const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({days:value==="none"?null:Number(value),automatic,...(automatic?{confirmation:"DELETE_EXPIRED_CONTENT"}:{})})});if(!r.ok)throw Error();apply(await r.json());setSuccess(true);window.dispatchEvent(new Event("drvo:privacy-updated"));}catch{setError(true);}finally{setBusy(false);}}
 return <section className="space-y-3 rounded-2xl border border-border bg-card p-4"><h2 className="text-sm font-black">مدة الاحتفاظ بمحتوى واتساب</h2><p className="text-xs text-muted-foreground">اختر مدة من تاريخ تخزين الرسالة في DRVO. حفظ المدة وحده لا يمحو البيانات. الحذف التلقائي لا يعمل إلا بعد موافقة صريحة وتفعيل الخدمة.</p>
 <select aria-label="مدة الاحتفاظ" disabled={busy||!saved} value={value} onChange={e=>{setValue(e.target.value);setConfirmed(false);setSuccess(false);if(e.target.value==="none")setAutomatic(false);}} className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm sm:w-auto"><option value="none">بدون حذف تلقائي</option>{[7,30,90,180,365].map(d=><option key={d} value={d}>{d} يوم</option>)}</select>
 {!saved&&!error&&<p role="status" className="text-sm text-muted-foreground">جاري تحميل إعداد الاحتفاظ…</p>}
 {saved&&<><label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={automatic} disabled={busy||value==="none"||(!saved.available&&!automatic)} onChange={e=>{setAutomatic(e.target.checked);setConfirmed(false);setSuccess(false);}}/><span>حذف محتوى الرسائل والمرفقات المنتهية تلقائيًا</span></label>
 {!saved.available&&<p className="text-xs text-muted-foreground">خدمة الحذف التلقائي غير متاحة حاليًا؛ يمكنك حفظ التفضيل أو إيقاف التفعيل.</p>}
 {automatic&&dirty&&<label className="flex items-start gap-2 rounded-lg border border-red-300 p-3 text-xs text-red-600"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>أوافق على محو المحتوى الأقدم من المدة المختارة، بما في ذلك الموجود حاليًا. لا يمكن استرجاع المحتوى الممحُو.</label>}
 {saved.preview&&<p className="text-xs text-muted-foreground">حسب المدة المحفوظة حاليًا (وليس اختيارًا لم يُحفظ بعد): {saved.preview.candidates.toLocaleString("ar-EG")} رسالة تجاوزت المدة، منها {saved.preview.eligible.toLocaleString("ar-EG")} مؤهلة للتنظيف. لا يشمل ذلك النسخ الاحتياطية أو كل البيانات المشتقة.</p>}
 <p className="text-xs font-bold">{saved.automatic?(saved.available?"الحذف التلقائي مفعّل":"التفعيل محفوظ، والخدمة متوقفة"):"الحذف التلقائي غير مفعّل"}</p></>}
 <Button size="sm" disabled={busy||!dirty||(automatic&&(!confirmed||!saved?.available))} onClick={()=>void save()}>{busy?"جاري الحفظ…":"حفظ الإعداد"}</Button>
 {success&&<p role="status" className="text-xs text-success">تم حفظ إعداد الاحتفاظ.</p>}{error&&<p role="alert" className="text-xs text-destructive">تعذر تحميل أو حفظ الإعداد.</p>}{saved&&<RetentionPreview/>}</section>;
}
