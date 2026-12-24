"use client";
import { useEffect,useState } from "react";
type Inventory={messages:number;hiddenMessages:number;olderMessages:number;olderMedia:number;hiddenMedia:number;days:number;removed:{phone:string;removedAtUtc:string}[]};
export function PrivacyCenterSummary(){
 const [days,setDays]=useState(90);
 const [revision,setRevision]=useState(0);
 useEffect(()=>{const refresh=()=>setRevision(n=>n+1);window.addEventListener("drvo:privacy-updated",refresh);return()=>window.removeEventListener("drvo:privacy-updated",refresh);},[]);
 const [data,setData]=useState<Inventory|null>(null);
 const [error,setError]=useState(false);
 useEffect(()=>{let active=true;setError(false);setData(null);fetch("/api/channels/whatsapp/privacy/inventory?days="+days,{cache:"no-store"}).then(async r=>{if(!r.ok)throw Error();const next=await r.json();if(active)setData(next);}).catch(()=>{if(active)setError(true);});return()=>{active=false;};},[days,revision]);
 const fmt=(n:number|undefined)=>n===undefined?"—":n.toLocaleString("ar-EG-u-nu-latn");
 return <div className="rounded-[1.75rem] border border-border/60 bg-card/50 p-6 shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] backdrop-blur-xl sm:p-7 space-y-5">
 <div className="flex items-center justify-between gap-2"><h2 className="font-display text-2xl font-black">ملخص بيانات واتساب</h2><button type="button" className="min-h-11 rounded-full border border-border/70 bg-surface/45 px-4 py-2 text-xs font-bold backdrop-blur transition hover:border-primary/50 hover:text-primary" onClick={()=>setRevision(n=>n+1)}>تحديث البيانات</button></div>
 <section aria-busy={!data&&!error} className="grid grid-cols-2 gap-2 sm:grid-cols-3" aria-label="ملخص البيانات">
 {[["رسائل محفوظة",data?.messages],["رسائل مخفية",data?.hiddenMessages],["أرقام تمت إزالتها",data?.removed.length]].map(([label,n])=><div key={String(label)} className="border-t border-border/70 pt-5"><p className="text-xs text-muted-foreground">{label}</p><p className="drvo-data mt-2 text-4xl font-black tabular-nums">{fmt(typeof n==="number"?n:undefined)}</p></div>)}
 </section>
 <section className="rounded-[1.5rem] border border-border/50 bg-surface/35 p-6 backdrop-blur-xl space-y-3"><h2 className="font-display text-xl font-black">معاينة الاحتفاظ بالبيانات</h2><p className="text-xs text-muted-foreground">اختر فترة لعرض عدد الرسائل التي تجاوزت عمرها التخزيني. هذه معاينة فقط، لا تحفظ سياسة حذف ولا تمحو أي بيانات.</p><label className="block text-xs font-bold">الفترة <select value={days} onChange={e=>setDays(Number(e.target.value))} className="ms-2 min-h-11 rounded-xl border border-border/70 bg-card/60 px-3 py-2 backdrop-blur">{[7,30,90,180,365].map(d=><option key={d} value={d}>{d} يوم</option>)}</select></label><div className="grid grid-cols-2 gap-6 text-xs"><div className="border-t border-border/70 pt-3">رسائل أقدم من الفترة<strong className="mt-1 block text-lg">{fmt(data?.olderMessages)}</strong></div><div className="border-t border-border/70 pt-3">مرفقات مرتبطة بها<strong className="mt-1 block text-lg">{fmt(data?.olderMedia)}</strong></div></div></section>
 <section className="rounded-[1.5rem] border border-border/50 bg-surface/35 p-6 backdrop-blur-xl space-y-3"><h2 className="font-display text-xl font-black">الأرقام التي تمت إزالتها</h2><p className="text-xs text-muted-foreground">ممنوعة من إعادة الظهور تلقائيًا. إزالة الرقم لا تمحو محتوى السجل السابق بذاتها.</p>{data?.removed.length===0&&<p className="text-xs text-muted-foreground">لا توجد أرقام تمت إزالتها.</p>}{data?.removed.map(r=><div key={r.phone} className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-xs"><bdi dir="ltr">+••• {String(r.phone).slice(-3)}</bdi><span className="text-muted-foreground">{new Date(r.removedAtUtc).toLocaleDateString("ar-EG-u-nu-latn")}</span></div>)}</section>
 {error&&<p role="alert" className="text-xs text-destructive">تعذر تحميل بيانات الخصوصية.</p>}
 </div>;
}
