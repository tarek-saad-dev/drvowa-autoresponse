"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

export function SetOwnerPasswordAction({ businessId, businessName, ownerEmails }: {
  businessId: string; businessName: string; ownerEmails: string[];
}) {
  const [expanded, setExpanded] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [reason, setReason] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const valid = password.length >= 8 && password === confirm && reason.trim().length > 0;

  async function apply() {
    if (!valid || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/admin/subscriptions/${businessId}/owner-password`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, confirmPassword: confirm, reason }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "تعذر تعيين كلمة المرور");
      setPassword(""); setConfirm(""); setReason(""); setExpanded(false);
      setMessage(`تم تعيين كلمة مرور جديدة لمالك ${businessName} وإلغاء جلساته الحالية`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر تعيين كلمة المرور");
    } finally { setBusy(false); }
  }

  return <div className="mt-2 space-y-2 text-xs">
    <Button variant="outline" onClick={() => setExpanded(!expanded)}>تعيين كلمة مرور المالك</Button>
    {expanded ? <div className="space-y-2 rounded-lg border border-border p-3">
      <p className="text-muted-foreground">
        تعيين كلمة مرور جديدة لمالك «{businessName}»{ownerEmails[0] ? ` (${ownerEmails[0]})` : ""}.
        سيتم إلغاء كل جلساته الحالية فورًا وسيحتاج لتسجيل الدخول بالجديدة.
      </p>
      <label className="block">كلمة المرور الجديدة (8 أحرف على الأقل)
        <input type={show ? "text" : "password"} value={password} autoComplete="new-password"
          onChange={e => setPassword(e.target.value)} maxLength={200}
          className="mt-1 min-h-10 w-full rounded-lg border border-input bg-card px-2" />
      </label>
      <label className="block">تأكيد كلمة المرور
        <input type={show ? "text" : "password"} value={confirm} autoComplete="new-password"
          onChange={e => setConfirm(e.target.value)} maxLength={200}
          className="mt-1 min-h-10 w-full rounded-lg border border-input bg-card px-2" />
      </label>
      {confirm && password !== confirm ? <p role="alert" className="text-warning">كلمتا المرور غير متطابقتين</p> : null}
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} /> إظهار كلمة المرور
      </label>
      <label className="block">سبب الإجراء
        <input value={reason} onChange={e => setReason(e.target.value)} maxLength={1000}
          className="mt-1 min-h-10 w-full rounded-lg border border-input bg-card px-2" />
      </label>
      <Button disabled={busy || !valid} onClick={apply}>{busy ? "جارٍ التنفيذ" : "تعيين كلمة المرور"}</Button>
    </div> : null}
    {message ? <p role="status">{message}</p> : null}
  </div>;
}
