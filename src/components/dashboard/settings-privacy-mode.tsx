"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { PrivacyMode } from "@/modules/messaging/privacy-mode-policy";
const endpoint = "/api/channels/whatsapp/privacy/mode";
const options: { mode: PrivacyMode; title: string; desc: string }[] = [
 {mode:"ALL", title:"كل المحادثات", desc:"الموظف يتعامل مع كل الأرقام غير المستثناة."},
 {mode:"BUSINESS_ONLY", title:"عملاء البيزنس فقط", desc:"يظهر السجل للأرقام المعتمدة فقط، ولا تُستقبل رسائل الأرقام غير المعتمدة."},
 {mode:"MANUAL", title:"تفعيل يدوي", desc:"تظهر الرسائل غير المستثناة، لكن الموظف الذكي يعمل فقط مع الأرقام المعتمدة."}
];
export function SettingsPrivacyMode() {
 const [value,setValue] = useState<{mode:PrivacyMode;approved:string[]}|null>(null);
 const [phone,setPhone] = useState("");
 const [busy,setBusy] = useState(false);
 const [error,setError] = useState("");
 const [notice,setNotice] = useState("");
 useEffect(() => { let active=true; fetch(endpoint,{cache:"no-store"}).then(async r=>{if(!active)return;if(!r.ok)throw Error();const data=await r.json();if(active)setValue(data);}).catch(()=>{if(active)setError("تعذر تحميل أوضاع الخصوصية.");});return()=>{active=false;};},[]);
 async function change(data: object) { setBusy(true);setError("");setNotice("");try{const r=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});if(!r.ok)throw Error();setValue(await r.json());setPhone("");setNotice("اتحفظ التغيير وبدأ تطبيقه.");window.dispatchEvent(new Event("drvo:privacy-updated"));}catch{setError("تعذر حفظ التغيير.");}finally{setBusy(false);} }
 if(!value&&!error)return <section aria-busy="true" className="rounded-[1.5rem] border border-border/50 bg-surface/35 p-6 backdrop-blur-xl text-sm text-muted-foreground">جاري تحميل وضع تشغيل الموظف الذكي…</section>;
 return <section className="rounded-[1.75rem] border border-border/60 bg-card/50 p-6 shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] backdrop-blur-xl sm:p-7 space-y-4" aria-label="وضع تشغيل واتساب">
  <h2 className="font-display text-2xl font-black">وضع تشغيل الموظف الذكي</h2>
  {value&&<><fieldset disabled={busy} className="space-y-2"><legend className="sr-only">وضع التشغيل</legend>{options.map(o=><button key={o.mode} type="button" aria-pressed={o.mode===value.mode} className={"block w-full rounded-[1.25rem] border p-4 text-start backdrop-blur transition "+(o.mode===value.mode?"border-primary/60 bg-primary/[0.08] shadow-[0_0_24px_color-mix(in_srgb,var(--primary)_18%,transparent)]":"border-border/60 bg-surface/35 hover:border-primary/40")} disabled={busy} onClick={()=>{if(o.mode!==value.mode&&window.confirm("تغيير الوضع يؤثر على ظهور المحادثات واستقبال الرسائل والردود التلقائية. لن يحذف السجل الموجود."))void change({action:"mode",mode:o.mode});}}><span className="block text-sm font-bold">{o.title}{o.mode===value.mode?" ✓":""}</span><span className="block text-xs text-muted-foreground">{o.desc}</span></button>)}</fieldset>
  <p className="text-xs text-muted-foreground">الأرقام المعتمدة مشتركة بين وضع البيزنس والتفعيل اليدوي. الاستثناء الشخصي له الأولوية دائمًا. تغيير الوضع لا يحذف السجل السابق، لكن وضع عملاء البيزنس فقط يخفي محادثات الأرقام غير المعتمدة.</p>
  <p className="text-xs font-bold">رقم عميل معتمد — يظهر في درڤو والموظف يرد عليه</p>
  <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();void change({action:"approve",phone});}}><input dir="ltr" type="tel" aria-label="رقم معتمد دولي" required value={phone} onChange={e=>setPhone(e.target.value)} placeholder="+201XXXXXXXXX" disabled={busy} className="min-h-12 min-w-0 flex-1 rounded-2xl border border-border/70 bg-card/60 px-4 py-3 text-base font-bold backdrop-blur transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25"/><Button type="submit" size="sm" disabled={busy||!phone.trim()}>اعتماد الرقم</Button></form>
  {value.approved.map(p=><div key={p} className="flex items-center justify-between border-t border-border py-2"><span dir="ltr" className="text-sm">+{p}</span><Button variant="outline" size="sm" disabled={busy} onClick={()=>void change({action:"revoke",phone:p})}>إلغاء الاعتماد</Button></div>)}
  </>}
  {notice&&<p role="status" className="text-xs font-bold text-success">{notice}</p>}
  {error&&<p role="alert" className="text-xs text-destructive">{error}</p>}
 </section>;
}
