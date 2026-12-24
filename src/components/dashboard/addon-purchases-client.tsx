"use client";
import { useState } from "react";

type Order = { OrderID:string; AddonCode:string; Quantity:number; AmountEgp:number; Status:string; PaymentReference:string|null;InvoiceNumber:number|null;ReceiptNumber:number|null };
const choices=[
 {code:"replies_250",label:"250 رد إضافي",price:99},
 {code:"replies_1000",label:"1,000 رد إضافي",price:249},
 {code:"replies_3000",label:"3,000 رد إضافي",price:599},
];
export function AddonPurchasesClient() {
 const [orders,setOrders]=useState<Order[]>([]);
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState("");
 const [selected,setSelected]=useState("");
 const [payer,setPayer]=useState("");
 const [reference,setReference]=useState("");
 const [draft,setDraft]=useState<string|null>(null);
 async function call(body?:Record<string,string>) {
  const response=await fetch("/api/billing/addons",{
   method:body?"POST":"GET",credentials:"same-origin",
   headers:body?{"Content-Type":"application/json"}:undefined,
   body:body?JSON.stringify(body):undefined,
  });
  if(!response.ok) throw new Error("تعذر إتمام العملية، راجع البيانات والمحاولة مرة أخرى.");
  return response.json();
 }
 async function run(action:()=>Promise<void>) {
  setLoading(true);setError("");
  try {await action();}catch(e){setError(e instanceof Error?e.message:"حدث خطأ");}
  finally {setLoading(false);}
 }
 // Same dark glass language as the billing page around it: hairlines,
 // translucent card, neon only on the chosen pack and the primary action.
 return <section className="mt-7 space-y-5 rounded-[1.75rem] border border-border/50 bg-surface/35 p-5 shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] backdrop-blur-xl sm:p-6">
  <div>
   <p className="drvo-eyebrow">إضافات الاستخدام</p>
   <h2 className="drvo-section-title mt-1.5">ردود إضافية عند الحاجة</h2>
   <p className="mt-1.5 text-sm leading-7 text-muted-foreground">اطلب إضافة، ثم أرسل بيانات التحويل للمراجعة. تأكيد التحويل لا يعني اعتماد الدفع.</p>
  </div>
  <div className="grid gap-3 sm:grid-cols-3">
   {choices.map(c=><button type="button" key={c.code} aria-pressed={selected===c.code} onClick={()=>{setSelected(c.code);setDraft(null);}}
    className={`min-h-24 rounded-[1.25rem] border p-4 text-start backdrop-blur transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none ${selected===c.code?"border-primary/60 bg-primary/10 shadow-[0_0_24px_color-mix(in_srgb,var(--primary)_22%,transparent)]":"border-border/50 bg-card/55 hover:border-primary/40"}`}>
    <span className="block text-sm font-black">{c.label}</span>
    <span className="drvo-data mt-2 block text-3xl font-black tabular-nums text-primary">{c.price} <span className="text-sm font-bold text-muted-foreground">ج</span></span>
   </button>)}
  </div>
  {selected&&!draft?<button type="button" disabled={loading} className="inline-flex min-h-12 items-center rounded-full bg-primary px-6 text-sm font-black text-primary-foreground shadow-[0_8px_28px_color-mix(in_srgb,var(--primary)_35%,transparent)] transition hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 motion-reduce:transition-none" onClick={()=>run(async()=>{
   const result=await call({action:"create",addonCode:selected,idempotencyKey:crypto.randomUUID()});
   setDraft(result.orderId);
  })}>إنشاء طلب الإضافة</button>:null}
  {draft?<form className="space-y-4 rounded-[1.5rem] border border-warning/30 bg-warning-soft/30 p-5 backdrop-blur" onSubmit={e=>{e.preventDefault();void run(async()=>{
   await call({action:"confirm",orderId:draft,payerName:payer,transferReference:reference});
   setDraft(null);setSelected("");setPayer("");setReference("");
   const r=await call();setOrders(r.orders||[]);
  });}}>
   <p className="text-sm">مرجع الطلب: <b dir="ltr" className="font-mono">{draft}</b></p>
   <label className="block text-sm font-bold">اسم المحوّل<input required maxLength={160} value={payer} onChange={e=>setPayer(e.target.value)} className="mt-1.5 h-12 w-full rounded-2xl border border-border/50 bg-surface/60 px-4 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"/></label>
   <label className="block text-sm font-bold">رقم عملية التحويل<input required maxLength={160} value={reference} onChange={e=>setReference(e.target.value)} className="mt-1.5 h-12 w-full rounded-2xl border border-border/50 bg-surface/60 px-4 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"/></label>
   <button disabled={loading} className="inline-flex min-h-12 items-center rounded-full bg-primary px-6 text-sm font-black text-primary-foreground shadow-[0_8px_28px_color-mix(in_srgb,var(--primary)_35%,transparent)] transition hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 motion-reduce:transition-none">إرسال تأكيد التحويل</button>
  </form>:null}
  {error?<p role="alert" className="rounded-2xl border border-destructive/30 bg-destructive-soft/40 px-4 py-3 text-sm font-bold text-destructive">{error}</p>:null}
  <button type="button" className="inline-flex min-h-11 items-center rounded-full px-3 text-sm font-black text-primary transition hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 motion-reduce:transition-none" disabled={loading} onClick={()=>run(async()=>{const r=await call();setOrders(r.orders||[]);})}>تحديث حالة طلباتي</button>
  {orders.length?<ul className="divide-y divide-[var(--hairline)] border-t border-[var(--hairline)]">{orders.map(o=><li className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm" key={o.OrderID}><span className="font-bold">{o.AddonCode}</span><span className="tabular-nums text-muted-foreground">{o.AmountEgp} ج · {o.Status}{o.InvoiceNumber?` · فاتورة #${o.InvoiceNumber}`:""}{o.ReceiptNumber?` · إيصال #${o.ReceiptNumber}`:""}</span></li>)}</ul>:null}
 </section>;
}
