"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { normalizeLiveTestPhone } from "@/modules/channels/live-test-phone";
import type { LiveTestConfig } from "@/modules/channels/live-test-config";

const endpoint = "/api/admin/whatsapp/live-test-config";

export function AdminWhatsAppLiveTestConfig() {
  const [config, setConfig] = useState<LiveTestConfig | null>(null);
  const [phone, setPhone] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        if (!res.ok) throw new Error("load");
        const data = await res.json() as LiveTestConfig;
        if (!controller.signal.aborted) { setConfig(data); setPhone(data.phone ?? ""); }
      } catch {
        if (!controller.signal.aborted) setError("تعذر تحميل إعدادات الاختبار. حاول مرة تانية.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [reload]);

  async function save() {
    if (!config || saving) return;
    const normalized = phone.trim() ? normalizeLiveTestPhone(phone) : null;
    if (phone.trim() && !normalized) { setError("اكتب رقم موبايل مصري أو رقم دولي صحيح."); return; }
    setSaving(true); setError(""); setSaved(false);
    try {
      const res = await fetch(endpoint, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: normalized, revision: config.revision }),
      });
      if (res.status === 409) {
        setConfig(null);
        setError("الإعدادات اتغيرت. أعد تحميلها قبل الحفظ.");
        return;
      }
      if (!res.ok) throw new Error("save");
      const data = await res.json() as LiveTestConfig;
      setConfig(data); setPhone(data.phone ?? ""); setSaved(true);
    } catch { setError("تعذر حفظ الرقم. حاول مرة تانية."); }
    finally { setSaving(false); }
  }

  return (
    <section dir="rtl" className="rounded-2xl border border-border bg-card p-5 space-y-4" aria-labelledby="live-test-config-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="live-test-config-title" className="text-base font-bold">اختبار جاهزية واتساب</h3>
          <p className="mt-1 text-sm text-muted-foreground">رقم DRVO المركزي لاختبارات الإرسال والاستقبال والرد التلقائي.</p>
        </div>
        <span className="rounded-full bg-secondary px-3 py-1 text-xs font-semibold">الاختبارات غير مفعلة</span>
      </div>
      {loading ? <p role="status" className="text-sm text-muted-foreground">جاري تحميل الإعدادات...</p> : config ? (
        <form className="space-y-3" onSubmit={event => { event.preventDefault(); void save(); }}>
          <label htmlFor="live-test-phone" className="block text-sm font-medium">رقم الاختبار</label>
          <div className="flex flex-wrap items-center gap-2">
            <input id="live-test-phone" dir="ltr" type="tel" autoComplete="off" maxLength={40}
              className="min-h-11 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-sm"
              value={phone} placeholder="+20..." disabled={saving}
              onChange={event => { setPhone(event.target.value); setSaved(false); setError(""); }} />
            <Button type="submit" loading={saving} disabled={phone.trim() === (config.phone ?? "")}>حفظ الرقم</Button>
          </div>
          <p className="text-xs text-muted-foreground">حفظ الرقم لا يرسل رسائل ولا يغير أي جلسة واتساب. اترك الحقل فارغًا لإزالة الرقم.</p>
          <p className="text-xs text-muted-foreground">التفعيل متوقف حتى يتم التحقق من ملكية الرقم وعزل حركة الاختبارات عن المحادثات العادية.</p>
        </form>
      ) : <Button variant="outline" onClick={() => { setLoading(true); setError(""); setReload(n => n + 1); }}>إعادة تحميل الإعدادات</Button>}
      {error && <p role="alert" className="text-sm text-warning">{error}</p>}
      {saved && <p role="status" className="text-sm text-success">تم حفظ الإعدادات. الاختبارات لسه غير مفعلة.</p>}
    </section>
  );
}
