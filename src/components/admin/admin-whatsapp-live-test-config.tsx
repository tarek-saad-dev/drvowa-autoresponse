"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { normalizeLiveTestPhone } from "@/modules/channels/live-test-phone";
import type { LiveTestConfig } from "@/modules/channels/live-test-config";

import type { LiveTestPreflightState } from "@/modules/channels/live-test-preflight-policy";

type Account = { businessId: string; channelConnectionId: string; name: string; maskedPhone: string | null };
const preflightCopy: Record<LiveTestPreflightState, string> = {
  NOT_CONFIGURED: "احفظ رقم الاختبار أولًا.",
  NOT_CONNECTED: "الحساب المختار غير متصل حاليًا.",
  IDENTITY_UNAVAILABLE: "جلسة واتساب لم توفر رقمها الحقيقي؛ لا يمكن تأكيد الهوية.",
  PHONE_MISMATCH: "الرقم المتصل لا يطابق رقم الاختبار المحفوظ.",
  AI_ENABLED: "الرقم مطابق، لكن الرد التلقائي مفعل. يلزم عزل الاختبارات قبل استخدام الحساب.",
  IDENTITY_MATCHED: "تمت مطابقة هوية الرقم المتصل. يلزم التحقق من عزل حركة الاختبارات قبل التفعيل.",
};

const endpoint = "/api/admin/whatsapp/live-test-config";

export function AdminWhatsAppLiveTestConfig({ accounts }: { accounts: Account[] }) {
  const [config, setConfig] = useState<LiveTestConfig | null>(null);
  const [phone, setPhone] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState("");
  const [checking, setChecking] = useState(false);
  const [preflight, setPreflight] = useState<LiveTestPreflightState | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        if (!res.ok) throw new Error("load");
        const data = await res.json() as LiveTestConfig;
        if (!controller.signal.aborted) { setConfig(data); setPhone(data.phone ?? ""); setSelected(data.diagnosticChannelConnectionId??""); }
      } catch {
        if (!controller.signal.aborted) setError("تعذر تحميل إعدادات الاختبار. حاول مرة تانية.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [reload]);

  async function verifyIdentity() {
    const account = accounts.find(item => item.channelConnectionId === selected);
    if (!config?.phone || !account || checking || saving || phone.trim() !== config.phone) return;
    setChecking(true); setError(""); setPreflight(null);
    try {
      const res = await fetch(endpoint + "/preflight", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ businessId: account.businessId, channelConnectionId: account.channelConnectionId, revision: config.revision }),
      });
      if (res.status === 409) {
        setConfig(null); setError("الإعدادات أو الجلسة اتغيرت. أعد تحميل الإعدادات."); return;
      }
      if (!res.ok) throw new Error("preflight");
      const data = await res.json() as { state: LiveTestPreflightState };
      if (!Object.prototype.hasOwnProperty.call(preflightCopy, data.state)) throw new Error("unknown state");
      setPreflight(data.state);
    } catch { setError("تعذر التحقق من جلسة الرقم حاليًا."); }
    finally { setChecking(false); }
  }

  async function save() {
    if (!config || saving || checking) return;
    const normalized = phone.trim() ? normalizeLiveTestPhone(phone) : null;
    if (phone.trim() && !normalized) { setError("اكتب رقم موبايل مصري أو رقم دولي صحيح."); return; }
    setSaving(true); setError(""); setSaved(false); setPreflight(null);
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

  async function toggleActivation(enabled:boolean){
    if(!config||saving||checking)return;
    const account=accounts.find(item=>item.channelConnectionId===selected);
    if(enabled&&(!account||preflight!=="IDENTITY_MATCHED"||phone.trim()!==config.phone))return;
    setSaving(true);setError("");setSaved(false);
    try{
      const body=enabled?{enabled:true,revision:config.revision,businessId:account!.businessId,channelConnectionId:account!.channelConnectionId}:{enabled:false,revision:config.revision};
      const res=await fetch(endpoint,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
      if(res.status===409){setError("تعذر التفعيل: راجع اعتماد الحساب وإعدادات السيرفر، أو أعد تحميل الإعدادات.");setPreflight(null);return;}
      if(!res.ok)throw new Error("activation");
      const data=await res.json() as LiveTestConfig;
      setConfig(data);setPhone(data.phone??"");setPreflight(null);setSaved(true);
    }catch{setError("تعذر تحديث حالة الاختبار.");}finally{setSaving(false);}
  }
  return (
    <section dir="rtl" className="rounded-2xl border border-border bg-card p-5 space-y-4" aria-labelledby="live-test-config-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="live-test-config-title" className="text-base font-bold">اختبار جاهزية واتساب</h3>
          <p className="mt-1 text-sm text-muted-foreground">رقم DRVO المركزي لاختبارات الإرسال والاستقبال والرد التلقائي.</p>
        </div>
        <span className="rounded-full bg-secondary px-3 py-1 text-xs font-semibold">{config?.enabled?"التشغيل التجريبي مفعّل في الإعدادات":"الاختبارات غير مفعلة"}</span>
      </div>
      {loading ? <p role="status" className="text-sm text-muted-foreground">جاري تحميل الإعدادات...</p> : config ? (
        <form className="space-y-3" onSubmit={event => { event.preventDefault(); void save(); }}>
          <label htmlFor="live-test-phone" className="block text-sm font-medium">رقم الاختبار</label>
          <div className="flex flex-wrap items-center gap-2">
            <input id="live-test-phone" dir="ltr" type="tel" autoComplete="off" maxLength={40}
              className="min-h-11 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-sm"
              value={phone} placeholder="+20..." disabled={saving || checking}
              onChange={event => { setPhone(event.target.value); setSaved(false); setError(""); setPreflight(null); }} />
            <Button type="submit" loading={saving} disabled={checking || phone.trim() === (config.phone ?? "")}>حفظ الرقم</Button>
          </div>
          <p className="text-xs text-muted-foreground">حفظ الرقم لا يرسل رسائل ولا يغير أي جلسة واتساب. اترك الحقل فارغًا لإزالة الرقم.</p>
          <p className="text-xs text-muted-foreground">تغيير الرقم يوقف التفعيل الحالي. التشغيل مقصور على النشاط التجريبي المعتمد من السيرفر.</p>
          <div className="space-y-2 border-t border-border pt-3">
            <label htmlFor="live-test-account" className="block text-sm font-medium">الحساب المرتبط برقم الاختبار</label>
            <div className="flex flex-wrap gap-2">
              <select id="live-test-account" className="min-h-11 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-sm"
                value={selected} disabled={checking || saving}
                onChange={event => { setSelected(event.target.value); setPreflight(null); }}>
                <option value="">اختار الحساب المرتبط</option>
                {accounts.map(account => <option key={account.channelConnectionId} value={account.channelConnectionId}>
                  {account.name}{account.maskedPhone ? " — " + account.maskedPhone : ""}
                </option>)}
              </select>
              <Button variant="outline" loading={checking} disabled={saving || !selected || !config.phone || phone.trim() !== config.phone}
                onClick={() => void verifyIdentity()}>تحقق من هوية الرقم</Button>
            </div>
            {preflight && <p role="status" className="text-sm text-muted-foreground">{preflightCopy[preflight]}</p>}
            <p className="text-xs text-muted-foreground">فحص الهوية فقط، بدون إرسال رسائل أو تغيير إعدادات الحساب.</p>
            <div className="flex flex-wrap gap-2"><Button variant={config.enabled?"outline":"primary"} disabled={saving||checking||(!config.enabled&&(preflight!=="IDENTITY_MATCHED"||phone.trim()!==config.phone))} onClick={()=>void toggleActivation(!config.enabled)}>{config.enabled?"إيقاف الاختبارات":"تفعيل الاختبار التجريبي"}</Button></div>
            <p className="text-xs text-muted-foreground">التفعيل يتطلب اعتمادًا منفصلًا على السيرفر. لا يبدأ إرسال الرسائل تلقائيًا.</p>
          </div>
        </form>
      ) : <Button variant="outline" onClick={() => { setLoading(true); setError(""); setReload(n => n + 1); }}>إعادة تحميل الإعدادات</Button>}
      {error && <p role="alert" className="text-sm text-warning">{error}</p>}
      {saved && <p role="status" className="text-sm text-success">تم حفظ الإعدادات.</p>}
    </section>
  );
}
