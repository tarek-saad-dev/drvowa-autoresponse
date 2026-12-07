"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

type Preview = { operationId: string; issuedAt: number; expiresAt: number; snapshotVersion: string; businessName: string; sourceEmail: string; destinationEmail: string; rollback: boolean; restoreRole: string; restoreStatus: string };
const inputClass = "mt-1 min-h-10 w-full min-w-0 rounded-lg border border-input bg-card px-2 text-sm";

export function OwnershipTransferAction({ businessId, businessName, ownerEmails }: { businessId: string; businessName: string; ownerEmails: string[] }) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const [sourceEmail, setSourceEmail] = useState(ownerEmails.length === 1 ? ownerEmails[0] : "");
  const [rollback, setRollback] = useState(false);
  const [destinationEmail, setDestinationEmail] = useState("");
  const [reason, setReason] = useState("");
  const [password, setPassword] = useState("");
  const [authorized, setAuthorized] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  function resetPreview() {
    setPreview(null); setPassword(""); setAuthorized(false); setMessage("");
  }

  async function submit() {
    if (busy || (preview && (!password || !authorized))) return;
    const action = preview ? "commit" : "preview";
    setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/admin/subscriptions/" + businessId + "/ownership-transfer", {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
        body: JSON.stringify({ action, sourceEmail, destinationEmail, reason, rollback,
          ...(preview ? { operationId: preview.operationId, issuedAt: preview.issuedAt, snapshotVersion: preview.snapshotVersion,
            adminPassword: password, customerAuthorizationConfirmed: authorized } : {}) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "تعذر تنفيذ الطلب");
      if (action === "preview") {
        setPreview(data as Preview);
      } else {
        resetPreview(); setExpanded(false); setSourceEmail(""); setDestinationEmail(""); setReason(""); setRollback(false);
        setMessage("تم تحديث الملكية بنجاح."); router.refresh();
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : "تعذر تنفيذ الطلب"); }
    finally { setBusy(false); setPassword(""); }
  }

  const valid = sourceEmail.trim() && destinationEmail.trim() && sourceEmail.trim().toLowerCase() !== destinationEmail.trim().toLowerCase() && reason.trim().length >= 5;
  return <div className="mt-2 space-y-2 text-xs font-normal">
    <Button type="button" variant="outline" disabled={busy || ownerEmails.length === 0} onClick={() => { resetPreview(); setSourceEmail(ownerEmails.length === 1 ? ownerEmails[0] : ""); setRollback(false); setExpanded(!expanded); }}>{expanded ? "إغلاق" : "نقل الملكية"}</Button>
    {ownerEmails.length === 0 ? <p className="text-muted-foreground">لا يوجد مالك نشط.</p> : null}
    {expanded ? <form className="space-y-3 rounded-xl border border-border p-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
      <p className="font-bold break-words">{businessName}</p>
      <p className="leading-5 text-muted-foreground">تنتقل ملكية نفس النشاط ببياناته واشتراكه دون نسخ أو حذف.</p>
      <label className="block">المالك الحالي<select className={inputClass} dir="ltr" required value={sourceEmail} disabled={busy || !!preview} onChange={e => setSourceEmail(e.target.value)}><option value="">اختر المالك</option>{ownerEmails.map(email => <option key={email} value={email}>{email}</option>)}</select></label>
      <label className="block">الإيميل الجديد (حساب مسجل)<input className={inputClass} type="email" dir="ltr" autoComplete="off" required maxLength={320} value={destinationEmail} disabled={busy || !!preview} onChange={e => setDestinationEmail(e.target.value)} /></label>
      <label className="block">سبب النقل / مرجع تفويض العميل<textarea className={inputClass} required minLength={5} maxLength={1000} value={reason} disabled={busy || !!preview} onChange={e => setReason(e.target.value)} /></label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={rollback} disabled={busy || !!preview} onChange={e => setRollback(e.target.checked)} /> استرجاع آخر نقل</label>
      {preview ? <>
        <div className="space-y-2 rounded-lg border border-border p-2">
          <p className="font-bold">{preview.businessName}</p>
          <p className="break-all" dir="ltr">{preview.sourceEmail} → {preview.destinationEmail}</p>
          <p>{preview.restoreStatus === "ACTIVE" ? "سيعود المالك الحالي إلى صلاحية عضويته السابقة: " + preview.restoreRole : "سيتم إلغاء وصول المالك الحالي لهذا النشاط."}</p>
        </div>
        <label className="flex items-start gap-2"><input type="checkbox" required checked={authorized} disabled={busy} onChange={e => setAuthorized(e.target.checked)} /> تحققت من هوية العميل وتفويضه بالنقل إلى هذا الحساب.</label>
        <label className="block">كلمة مرور مدير المنصة<input type="password" autoComplete="current-password" className={inputClass} required maxLength={1024} value={password} disabled={busy} onChange={e => setPassword(e.target.value)} /></label>
        <Button type="button" variant="outline" disabled={busy} onClick={resetPreview}>تعديل البيانات</Button>
      </> : null}
      <Button type="submit" disabled={busy || !valid || (!!preview && (!password || !authorized))}>{busy ? "جارٍ التنفيذ" : preview ? (rollback ? "تأكيد الاسترجاع" : "تأكيد نقل الملكية") : "مراجعة النقل"}</Button>
    </form> : null}
    {message ? <p role="status" className="break-words">{message}</p> : null}
  </div>;
}
