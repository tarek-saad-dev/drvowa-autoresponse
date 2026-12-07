"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

type Challenge = { operationId: string; issuedAt: number; expiresAt: number; businessName: string; sourceEmail: string; destinationEmail: string; rollback: boolean; restoreRole: string; restoreStatus: string };
const inputClass = "mt-1 min-h-10 w-full min-w-0 rounded-lg border border-input bg-card px-2 text-sm";

export function OwnershipTransferAction({ businessId, businessName, ownerEmails, available }: { businessId: string; businessName: string; ownerEmails: string[]; available: boolean }) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const [sourceEmail, setSourceEmail] = useState(ownerEmails.length === 1 ? ownerEmails[0] : "");
  const [rollback, setRollback] = useState(false);
  const [destinationEmail, setDestinationEmail] = useState("");
  const [reason, setReason] = useState("");
  const [password, setPassword] = useState("");
  const [sourceCode, setSourceCode] = useState("");
  const [destinationCode, setDestinationCode] = useState("");
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  function reset() {
    setChallenge(null); setPassword(""); setSourceCode(""); setDestinationCode(""); setMessage("");
  }

  async function submit(action: "request" | "commit") {
    if (busy || !password || (action === "commit" && !challenge)) return;
    if (action === "commit" && !window.confirm((rollback ? "استرجاع ملكية " : "نقل ملكية ") + businessName + " إلى " + challenge!.destinationEmail + (challenge!.restoreStatus === "ACTIVE" ? " وإعادة صلاحية العضو السابقة؟" : " وإلغاء وصول المالك الحالي لهذا النشاط؟"))) return;
    setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/admin/subscriptions/" + businessId + "/ownership-transfer", {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
        body: JSON.stringify({ action, sourceEmail, destinationEmail, reason, rollback, adminPassword: password,
          ...(action === "commit" && challenge ? { operationId: challenge.operationId, issuedAt: challenge.issuedAt, sourceCode, destinationCode } : {}) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "تعذر تنفيذ الطلب");
      if (action === "request") {
        setChallenge(data as Challenge);
        setMessage("تم إرسال رموز الموافقة للبريدين. لم تتغير الملكية بعد.");
      } else {
        reset(); setExpanded(false); setSourceEmail(""); setDestinationEmail(""); setReason(""); setRollback(false);
        setMessage("تم تحديث الملكية بنجاح."); router.refresh();
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : "تعذر تنفيذ الطلب"); }
    finally { setBusy(false); setPassword(""); }
  }

  const canRequest = sourceEmail.trim() && destinationEmail.trim() && sourceEmail.trim().toLowerCase() !== destinationEmail.trim().toLowerCase() && reason.trim().length >= 5;
  return <div className="mt-2 space-y-2 text-xs font-normal">
    <Button variant="outline" disabled={busy || !available || ownerEmails.length === 0} onClick={() => { reset(); setSourceEmail(ownerEmails.length === 1 ? ownerEmails[0] : ""); setRollback(false); setExpanded(!expanded); }}> {expanded ? "إغلاق نقل الملكية" : "نقل الملكية"} </Button>
    {!available ? <p className="text-muted-foreground">النقل غير متاح حتى إعداد التحقق بالبريد.</p> : ownerEmails.length === 0 ? <p className="text-muted-foreground">لا يوجد مالك نشط.</p> : null}
    {expanded ? <form className="space-y-3 rounded-xl border border-border p-3" onSubmit={e => { e.preventDefault(); void submit(challenge ? "commit" : "request"); }}>
      <p className="font-bold break-words">{businessName}</p>
      <p className="leading-5 text-muted-foreground">نقل النشاط فقط دون نسخ البيانات أو دمج الحسابات، بعد تأكيد البريدين.</p>
      <label className="flex items-center gap-2"><input type="checkbox" checked={rollback} disabled={busy || !!challenge} onChange={e => setRollback(e.target.checked)} /> استرجاع آخر عملية نقل وصلاحيات العضوية السابقة</label>
      <label className="block">بريد المالك الحالي<select className={inputClass} dir="ltr" required value={sourceEmail} disabled={busy || !!challenge} onChange={e => setSourceEmail(e.target.value)}><option value="">اختر المالك</option>{ownerEmails.map(email => <option key={email} value={email}>{email}</option>)}</select></label>
      <label className="block">البريد الجديد (حساب مسجل)<input className={inputClass} type="email" dir="ltr" autoComplete="off" required maxLength={320} value={destinationEmail} disabled={busy || !!challenge} onChange={e => setDestinationEmail(e.target.value)} /></label>
      <label className="block">سبب النقل<textarea className={inputClass} required minLength={5} maxLength={1000} value={reason} disabled={busy || !!challenge} onChange={e => setReason(e.target.value)} /></label>
      {challenge ? <>
        <p className="break-all" dir="ltr">{challenge.sourceEmail} → {challenge.destinationEmail}</p>
        <p>{challenge.restoreStatus === "ACTIVE" ? "سيعود المالك الحالي إلى صلاحية عضويته السابقة: " + challenge.restoreRole : "سيتم إلغاء وصول المالك الحالي لهذا النشاط."}</p>
        <p>صلاحية الرموز 15 دقيقة. لا تدخل أي رمز تسجيل دخول.</p>
        <label className="block">رمز موافقة المالك الحالي<input className={inputClass} dir="ltr" autoComplete="off" required maxLength={43} disabled={busy} value={sourceCode} onChange={e => setSourceCode(e.target.value)} /></label>
        <label className="block">رمز موافقة المالك الجديد<input className={inputClass} dir="ltr" autoComplete="off" required maxLength={43} disabled={busy} value={destinationCode} onChange={e => setDestinationCode(e.target.value)} /></label>
        <Button type="button" variant="outline" disabled={busy} onClick={reset}>تعديل الطلب / طلب رموز جديدة</Button>
      </> : null}
      <label className="block">كلمة مرور مدير المنصة<input type="password" autoComplete="current-password" className={inputClass} required maxLength={1024} value={password} disabled={busy} onChange={e => setPassword(e.target.value)} /></label>
      <Button type="submit" disabled={busy || !password || !canRequest || (!!challenge && (sourceCode.trim().length !== 43 || destinationCode.trim().length !== 43))}>{busy ? "جارٍ التنفيذ" : challenge ? "تأكيد نقل الملكية" : "إرسال رموز الموافقة"}</Button>
    </form> : null}
    {message ? <p role="status" className="break-words">{message}</p> : null}
  </div>;
}
