"use client";
import {useEffect,useRef,useState} from "react";
type Cleanup={pendingMessages:number;eligibleMessages:number;pendingFiles:number;deletedFiles:number;status:"PENDING"|"CONTENT_CLEANED"};
type Preview={contacts:number;conversations:number;messages:number;revision:{id:string;at:string}|null;cleanup:Cleanup|null};
const url="/api/channels/whatsapp/privacy/reset";
export function PrivacyWorkspaceReset(){
 const [preview,setPreview]=useState<Preview|null>(null),[open,setOpen]=useState(false),[confirm,setConfirm]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(false),[done,setDone]=useState(false);
 const inFlight=useRef(false);
 const [refreshing,setRefreshing]=useState(false);
 const [uncertain,setUncertain]=useState(false);
 useEffect(()=>{let active=true;fetch(url,{cache:"no-store"}).then(async r=>{if(!r.ok)throw Error();const d=await r.json();if(active)setPreview(d);}).catch(()=>{if(active)setError(true);});return()=>{active=false;};},[]);
 async function refresh(){if(inFlight.current)return;inFlight.current=true;setRefreshing(true);try{const r=await fetch(url,{cache:"no-store"});if(!r.ok)throw Error();setPreview(await r.json());setError(false);setUncertain(false);}catch{setError(true);}finally{inFlight.current=false;setRefreshing(false);}}
 useEffect(()=>{if(preview?.cleanup?.status!=="PENDING"||busy||open||refreshing||uncertain)return;let active=true;const timer=window.setInterval(()=>{fetch(url,{cache:"no-store"}).then(async r=>{if(r.ok){const next=await r.json();if(active)setPreview(next);}}).catch(()=>{});},5000);return()=>{active=false;window.clearInterval(timer);};},[preview?.cleanup?.status,busy,open,refreshing,uncertain]);
 async function reset(){
  if(confirm!=="مسح الكل"||busy||uncertain||!preview||inFlight.current)return;
  inFlight.current=true;setBusy(true);setError(false);
  try{
   const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({confirmation:confirm})});
   if(!r.ok)throw Error();
   const data=await r.json();
   // A confirmed reset must not be reported as failed just because the
   // following read fails. Never encourage repeating a destructive request.
   setPreview({contacts:0,conversations:0,messages:0,revision:data.revision,cleanup:data.cleanup??null});
   setDone(true);setOpen(false);setConfirm("");
   window.dispatchEvent(new Event("drvo:privacy-updated"));
   try{const fresh=await fetch(url,{cache:"no-store"});if(fresh.ok)setPreview(await fresh.json());}catch{/* confirmed reset remains successful */}
  }catch{setError(true);setUncertain(true);setPreview(null);setOpen(false);setConfirm("");}
  finally{inFlight.current=false;setBusy(false);}
 }
 return <section id="reset-whatsapp" className="space-y-3 rounded-[1.75rem] border border-destructive/30 bg-destructive/[0.07] p-6 shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] backdrop-blur-xl sm:p-7"><h2 className="font-display text-2xl font-black text-destructive">مسح سجل واتساب والبدء من جديد</h2><p className="text-xs leading-6 text-muted-foreground">لو استوردت الشاتات والأرقام بالغلط، ابدأ سجلًا جديدًا في درڤو وأوقف استيراد المحادثات القديمة. سيُخفى السجل السابق ويُمسح محتواه من التخزين الأساسي بعد التنظيف. يشمل الرسائل الجديدة والقديمة الموجودة قبل المسح. حساب واتساب نفسه وبيانات CRM المستقلة لا تتغير.</p>
 {preview&&<div className="grid grid-cols-3 gap-2 text-center text-xs">{[[preview.conversations,"محادثة"],[preview.contacts,"جهة اتصال"],[preview.messages,"رسالة"]].map(([n,label])=><div key={String(label)} className="rounded-lg bg-surface p-2"><strong className="block text-lg">{n}</strong>{label}</div>)}</div>}
 {preview?.revision&&<p className="text-xs text-muted-foreground">آخر بداية جديدة: {new Date(preview.revision.at).toLocaleString("ar-EG-u-nu-latn")}. السجل السابق مخفي.</p>}
 {preview?.cleanup&&<div className="rounded-2xl bg-surface/60 p-3 space-y-2"><h3 className="text-xs font-black">{preview.cleanup.status==="CONTENT_CLEANED"?"تم تنظيف محتوى السجل في التخزين الأساسي":"تنظيف المحتوى متبقٍ"}</h3><p className="text-xs text-muted-foreground">رسائل متبقية: {preview.cleanup.pendingMessages.toLocaleString("ar-EG-u-nu-latn")} · ملفات في طابور التنظيف: {preview.cleanup.pendingFiles.toLocaleString("ar-EG-u-nu-latn")}</p>{preview.cleanup.pendingMessages>preview.cleanup.eligibleMessages&&<p className="text-xs text-muted-foreground">بعض الرسائل مرتبطة بمهام غير منتهية ولن يتم مسحها قبل انتهائها.</p>}<p className="text-xs text-muted-foreground">التنظيف يشمل محتوى الرسائل والمرفقات في التخزين الأساسي، ولا يشمل النسخ الاحتياطية أو كل السجلات المشتقة.</p><button type="button" className="text-xs font-bold text-primary" disabled={refreshing||busy} onClick={()=>void refresh()}>تحديث حالة التنظيف</button></div>}
 {done&&<p role="status" className="text-xs font-bold text-success">تم بدء سجل جديد وإيقاف الاستيراد القديم.</p>}
 {!open?<button type="button" disabled={!preview||busy||refreshing||uncertain} onClick={()=>{setDone(false);setOpen(true);}} className="min-h-12 rounded-full border border-destructive/50 px-5 py-3 text-xs font-bold text-destructive backdrop-blur transition hover:bg-destructive/10 disabled:opacity-50">مسح الكل</button>:<div className="space-y-3 rounded-[1.5rem] border border-destructive/40 bg-destructive/[0.06] p-5 backdrop-blur"><p className="text-xs font-bold">هذه العملية تشمل كل سجل واتساب لهذا النشاط، ولا يمكن إرجاع عرضه من الواجهة. الرسائل المستقبلية المسموح بها ستظهر من جديد. تنظيف المحتوى يبدأ تلقائيًا عند تفعيل عامل التنظيف على الخادم، أو من خلال صيانة الإدارة.</p><label className="block text-xs">اكتب «مسح الكل» للتأكيد<input value={confirm} onChange={e=>setConfirm(e.target.value)} disabled={busy} className="mt-2 block min-h-12 w-full rounded-2xl border border-border/70 bg-card/60 px-4 py-3 backdrop-blur"/></label><div className="flex gap-2"><button type="button" disabled={busy||confirm!=="مسح الكل"} onClick={()=>void reset()} className="min-h-11 rounded-full bg-destructive px-5 py-2 text-xs font-bold text-destructive-foreground disabled:opacity-50">{busy?"جاري التنفيذ…":"تأكيد المسح"}</button><button type="button" disabled={busy} onClick={()=>{setOpen(false);setConfirm("");}} className="min-h-11 rounded-full border border-border/70 px-4 py-2 text-xs font-bold backdrop-blur">إلغاء</button></div></div>}
 {error&&<div role="alert" className="space-y-2 text-sm text-destructive"><p>{uncertain?"لم نتمكن من التأكد من نتيجة طلب المسح. حدّث الحالة أولًا؛ لا تكرر الطلب قبل التحقق.":"تعذر تحميل حالة السجل."}</p><button type="button" disabled={refreshing||busy} onClick={()=>void refresh()} className="min-h-11 rounded-full border border-border/70 px-4 py-2 font-bold backdrop-blur">{refreshing?"جاري التحديث…":"إعادة فحص الحالة"}</button></div>}</section>;
}
