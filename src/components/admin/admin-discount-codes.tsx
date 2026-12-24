"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  DISCOUNT_FORM_DEFAULTS,
  DISCOUNT_HARD_LIMITS,
  discountRisks,
} from "@/modules/pricing/discount-safety";

type DiscountRow = {
  Code:string;PartnerDisplayName:string|null;Kind:"PERCENT"|"FIXED";Value:number;MaxRedemptions:number|null;
  PlanCode:string|null;BillingInterval:string|null;ExpiresAtUtc:string|null;
  IsActive:boolean;Reserved:number;Redeemed:number;
};
type FormData = {
  code:string;partnerDisplayName:string;kind:"PERCENT"|"FIXED";value:string;maxRedemptions:string;
  planCode:string;billingInterval:string;expiresAt:string;
};
// Conservative defaults (see discount-safety): never open the form with a
// deep/wide/long-lived offer pre-filled. Expiry defaults to +30 days.
function defaultExpiryLocal():string{
  const d=new Date(Date.now()+DISCOUNT_FORM_DEFAULTS.expiryDays*86_400_000);
  const pad=(n:number)=>String(n).padStart(2,"0");
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function initialForm():FormData{
  return {code:"",partnerDisplayName:"",kind:DISCOUNT_FORM_DEFAULTS.kind,
    value:DISCOUNT_FORM_DEFAULTS.value,maxRedemptions:DISCOUNT_FORM_DEFAULTS.maxRedemptions,
    planCode:DISCOUNT_FORM_DEFAULTS.planCode,billingInterval:DISCOUNT_FORM_DEFAULTS.billingInterval,
    expiresAt:defaultExpiryLocal()};
}

export function AdminDiscountCodes(){
  const [items,setItems]=useState<DiscountRow[]>([]);
  const [form,setForm]=useState<FormData>(initialForm);
  const [loading,setLoading]=useState(true);
  const [confirmRisk,setConfirmRisk]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const reload=useCallback(async()=>{
    const response=await fetch("/api/admin/discount-codes",{cache:"no-store"});
    const result=await response.json();
    if(!response.ok) throw new Error(result.error ?? "تعذر تحميل الأكواد");
    setItems(result.codes??[]);
  },[]);
  useEffect(()=>{
    let active=true;
    void fetch("/api/admin/discount-codes",{cache:"no-store"})
      .then(async response=>{
        const result=await response.json();
        if(!response.ok)throw new Error(result.error??"تعذر تحميل الأكواد");
        return result;
      })
      .then(result=>{if(active)setItems(result.codes??[]);})
      .catch(error=>{if(active)setError(error instanceof Error?error.message:"تعذر التحميل");})
      .finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[]);
  async function call(body:Record<string,unknown>){
    setBusy(true);setError("");setNotice("");
    try{
      const response=await fetch("/api/admin/discount-codes",{
        method:"POST",headers:{"Content-Type":"application/json"},
        credentials:"same-origin",body:JSON.stringify(body)});
      const result=await response.json();
      if(!response.ok) throw new Error(result.error??"تعذر حفظ الكود");
      await reload();setNotice("تم حفظ التعديل بنجاح");
      if(body.action==="create"){setForm(initialForm());setConfirmRisk(false);}
    }catch(e){setError(e instanceof Error?e.message:"حدث خطأ");}
    finally{setBusy(false);}
  }
  const risks=useMemo(()=>discountRisks({
    kind:form.kind,value:Number(form.value)||0,
    maxRedemptions:form.maxRedemptions?Number(form.maxRedemptions):null,
    planCode:form.planCode||null,billingInterval:form.billingInterval||null,
    expiresAtUtc:form.expiresAt?new Date(form.expiresAt).toISOString():null,
  }),[form]);
  const riskBlocked=risks.length>0&&!confirmRisk;
  return <div className="grid gap-5 xl:grid-cols-[minmax(300px,380px)_minmax(0,1fr)]">
    <form className="space-y-4 rounded-2xl border border-border bg-card p-5"
      onSubmit={e=>{e.preventDefault();void call({
        action:"create",code:form.code.toUpperCase().trim(),partnerDisplayName:form.partnerDisplayName.trim()||null,kind:form.kind,
        value:Number(form.value),
        maxRedemptions:form.maxRedemptions?Number(form.maxRedemptions):null,
        planCode:form.planCode||null,billingInterval:form.billingInterval||null,
        startsAtUtc:null,expiresAtUtc:form.expiresAt?new Date(form.expiresAt).toISOString():null,
        confirmHighDiscount:confirmRisk,
      });}}>
      <div><h2 className="text-lg font-bold">إنشاء كود خصم</h2>
      <p className="mt-1 text-xs text-muted-foreground">خصم على الاشتراكات المدفوعة فقط، وليس رصيد الردود الإضافي.</p></div>
      <label className="block text-sm font-semibold">الكود
        <input className="mt-1 min-h-11 w-full rounded-lg border border-input bg-card p-2 font-mono uppercase text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
          dir="ltr" required minLength={3} maxLength={32} pattern="[A-Za-z0-9_-]{3,32}"
          value={form.code} placeholder="DRVO20" onChange={e=>setForm({...form,code:e.target.value.toUpperCase()})}/>
      </label>
      <label className="block text-sm font-semibold">اسم المؤثر أو صاحب الرابط (اختياري)
        <input className="mt-1 min-h-11 w-full rounded-lg border border-input bg-card p-2 text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
          maxLength={80} value={form.partnerDisplayName} placeholder="مثال: عرض خاص مع أحمد"
          onChange={e=>setForm({...form,partnerDisplayName:e.target.value})}/>
      </label>
      <p className="text-xs text-muted-foreground">هيظهر الاسم في صفحة العرض الخاصة بالكود.</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block text-sm">نوع الخصم
          <select className="mt-1 min-h-11 w-full rounded-lg border border-input bg-card p-2 text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
            value={form.kind} onChange={e=>setForm({...form,kind:e.target.value as FormData["kind"]})}>
            <option value="PERCENT">نسبة %</option><option value="FIXED">مبلغ بالجنيه</option>
          </select>
        </label>
        <label className="block text-sm">القيمة
          <input className="mt-1 min-h-11 w-full rounded-lg border border-input bg-card p-2 text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
            type="number" required min={0.01} max={form.kind==="PERCENT"?DISCOUNT_HARD_LIMITS.percentValue:DISCOUNT_HARD_LIMITS.fixedValueEgp}
            step={0.01} value={form.value} onChange={e=>setForm({...form,value:e.target.value})}/>
        </label>
      </div>
      <label className="block text-sm">عدد الاستخدامات (اتركها فاضية بدون حد إجمالي)
        <input className="mt-1 min-h-11 w-full rounded-lg border border-input bg-card p-2 text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
          type="number" min={1} max={100000} value={form.maxRedemptions}
          onChange={e=>setForm({...form,maxRedemptions:e.target.value})}/>
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="block text-sm">الباقة
          <select className="mt-1 min-h-11 w-full rounded-lg border border-input bg-card p-2 text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
            value={form.planCode} onChange={e=>setForm({...form,planCode:e.target.value})}>
            <option value="">كل الباقات</option><option value="STARTER">Starter</option>
            <option value="PRO">Pro</option><option value="BUSINESS">Business</option>
          </select>
        </label>
        <label className="block text-sm">المدة
          <select className="mt-1 min-h-11 w-full rounded-lg border border-input bg-card p-2 text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
            value={form.billingInterval} onChange={e=>setForm({...form,billingInterval:e.target.value})}>
            <option value="">شهري وسنوي</option><option value="MONTHLY">شهري فقط</option>
            <option value="ANNUAL">سنوي فقط</option>
          </select>
        </label>
      </div>
      <label className="block text-sm">ينتهي في (افتراضيًا بعد 30 يومًا)
        <input className="mt-1 min-h-11 w-full rounded-lg border border-input bg-card p-2 text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
          type="datetime-local" suppressHydrationWarning value={form.expiresAt} onChange={e=>setForm({...form,expiresAt:e.target.value})}/>
      </label>
      <p className="text-xs leading-6 text-muted-foreground">الكود مرة واحدة لكل نشاط. الاستخدامات المحجوزة في طلبات الدفع المفتوحة تتحسب ضمن الحد، والإلغاء بيرجّع المكان تلقائيًا. الخصم لا يقلل المبلغ النهائي لأقل من جنيه واحد.</p>
      {risks.length?<div role="alert" className="space-y-2 rounded-xl border border-warning/40 bg-warning-soft/40 p-3 text-sm">
        <p className="font-bold text-warning">تنبيه: الكود ده فيه قيم خطرة</p>
        <ul className="list-inside list-disc space-y-1 text-xs leading-6 text-foreground">
          {risks.map(risk=><li key={risk.code}>{risk.message}</li>)}
        </ul>
        <label className="flex min-h-11 cursor-pointer items-center gap-2 font-semibold">
          <input type="checkbox" className="h-5 w-5 shrink-0 accent-primary"
            checked={confirmRisk} onChange={e=>setConfirmRisk(e.target.checked)}/>
          أؤكد إن القيم دي مقصودة لحملة محددة
        </label>
      </div>:null}
      <button disabled={busy||riskBlocked} type="submit" className="min-h-11 w-full rounded-xl bg-primary px-4 py-3 font-bold text-primary-foreground transition-colors hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50">
        {busy?"جاري الحفظ…":riskBlocked?"أكّد القيم الخطرة أولًا":"إنشاء الكود"}
      </button>
    </form>
    <section className="min-w-0 space-y-3 rounded-2xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-lg font-bold">الأكواد الحالية</h2>
        <p className="text-xs text-muted-foreground">تقدر توقف الكود في أي لحظة، بدون التأثير على المدفوعات السابقة.</p></div>
        <button onClick={()=>void reload().catch(e=>setError(String(e)))} type="button"
          className="min-h-10 rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">تحديث</button>
      </div>
      {error?<p role="alert" className="text-sm text-destructive">{error}</p>:null}
      {notice?<p role="status" className="text-sm text-primary">{notice}</p>:null}
      {loading?<div role="status" aria-label="جاري تحميل أكواد الخصم" className="space-y-2">
        {[0,1,2].map(i=><div key={i} aria-hidden="true" className="h-20 animate-pulse rounded-xl bg-surface motion-reduce:animate-none"/>)}
      </div>:!items.length?<p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">مفيش أكواد خصم لسه.</p>:null}
      <div className="space-y-2">
        {items.map(item=><article key={item.Code} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-4">
          <div className="min-w-0">
            <b dir="ltr" className="block font-mono">{item.Code}</b>
            {item.PartnerDisplayName?<p className="text-xs text-primary">{item.PartnerDisplayName}</p>:null}
            <p className="text-sm">{item.Kind==="PERCENT"?item.Value+"%":item.Value+" ج"} خصم
              {" · "}{item.PlanCode??"كل الباقات"}{" · "}{item.BillingInterval==="ANNUAL"?"سنوي":item.BillingInterval==="MONTHLY"?"شهري":"شهري وسنوي"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {item.Redeemed} مستخدم · {item.Reserved} مستخدم/محجوز
              {item.MaxRedemptions?" من "+item.MaxRedemptions:""}
              {item.ExpiresAtUtc?" · ينتهي "+new Date(item.ExpiresAtUtc).toLocaleDateString("ar-EG",{timeZone:"Africa/Cairo"})+" بتوقيت القاهرة":""}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a href={`/promo/${encodeURIComponent(item.Code)}`} target="_blank" rel="noopener noreferrer"
              className="inline-flex min-h-10 items-center rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm font-bold text-primary transition-colors hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              معاينة صفحة العرض
            </a>
            <button type="button" className="min-h-10 rounded-lg border border-input bg-card px-3 py-2 text-sm font-semibold text-foreground transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              onClick={()=>void navigator.clipboard.writeText(
                `https://drvoautorespond.com/promo/${encodeURIComponent(item.Code)}`
              ).then(()=>setNotice("تم نسخ الرابط الخاص بالكود")).catch(()=>setError("تعذر نسخ الرابط"))}>
              نسخ رابط المؤثر
            </button>
          </div>
          <button type="button" disabled={busy}
            className="min-h-10 rounded-lg border border-input bg-card px-3 py-2 text-sm font-semibold text-foreground transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
            onClick={()=>void call({action:"toggle",code:item.Code,active:!item.IsActive})}>
            {item.IsActive?"إيقاف الكود":"إعادة تفعيل"}
          </button>
        </article>)}
      </div>
    </section>
  </div>;
}
