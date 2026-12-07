"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { normalizePairingPhone } from "@/modules/channels/pairing-phone";

function PhonePairing() {
  const id = useId();
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    requestRef.current?.abort();
    if (timer.current) clearTimeout(timer.current);
  }, []);

  async function requestCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (requestRef.current) return;
    const phoneNumber = normalizePairingPhone(phone);
    if (!phoneNumber) { setError("اكتب رقم واتساب كامل بكود الدولة، من غير صفر البداية."); return; }
    if (timer.current) clearTimeout(timer.current);
    setError(""); setCode(null); setCopied(false); setBusy(true);
    const controller = new AbortController();
    requestRef.current = controller;
    try {
      const response = await fetch("/api/channels/whatsapp/pairing-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phoneNumber }),
        cache: "no-store",
        signal: controller.signal,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || typeof data.pairingCode !== "string" || !/^[A-Z0-9]{8}$/i.test(data.pairingCode)) {
        const message = response.status === 429
          ? "استنى شوية قبل ما تطلب كود تاني."
          : data.code === "PAIRING_NOT_READY"
          ? "الاتصال لسه مش جاهز. جرّب تاني لما تجهيز الربط يخلص."
          : "تعذر إنشاء الكود. جرّب تاني أو استخدم QR.";
        throw new Error(message);
      }
      if (controller.signal.aborted) return;
      setCode(data.pairingCode);
      // A conservative display timeout, not a claim about WhatsApp's expiry.
      timer.current = setTimeout(() => {
        setCode(null); setCopied(false); setError("اطلب كود جديد لو لسه مربطتش واتساب.");
      }, 120_000);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "تعذر إنشاء الكود.");
    } finally {
      if (requestRef.current === controller) requestRef.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function copyCode() {
    if (!code) return;
    try { await navigator.clipboard.writeText(code); setCopied(true); }
    catch { setCopied(false); }
  }

  return (
    <div className="space-y-4 py-3">
      <p className="text-sm text-muted-foreground">اربط واتساب من غير كاميرا. اكتب رقم واتساب اللي عايز تربطه بكود الدولة.</p>
      <form onSubmit={requestCode} className="space-y-3">
        <label htmlFor={id} className="block text-sm font-bold">رقم واتساب</label>
        <input id={id} type="tel" dir="ltr" autoComplete="tel" inputMode="tel"
          placeholder="+20 10 1234 5678" maxLength={30} value={phone} disabled={busy || !!code}
          onChange={(event) => setPhone(event.target.value)}
          className="w-full rounded-lg border border-input bg-card px-3 py-2 text-sm" required />
        {!code && <Button type="submit" size="sm" loading={busy} disabled={!phone.trim()}>احصل على كود الربط</Button>}
      </form>
      {code && (
        <div className="space-y-3 rounded-xl border border-border bg-surface/45 p-4 text-center">
          <p className="text-sm font-bold">كود الربط المؤقت</p>
          <p dir="ltr" className="select-all font-mono text-2xl font-bold tracking-widest sm:text-3xl" aria-live="polite">{code.slice(0, 4)}-{code.slice(4)}</p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void copyCode()}>{copied ? "تم النسخ" : "نسخ الكود"}</Button>
            <Button variant="ghost" size="sm" onClick={() => { if (timer.current) clearTimeout(timer.current); setCode(null); setCopied(false); }}>طلب كود جديد</Button>
          </div>
          <p className="text-xs text-muted-foreground">الكود ده لحسابك فقط. متشاركوش مع أي حد.</p>
        </div>
      )}
      <ol className="list-decimal space-y-1 pe-4 ps-5 text-sm leading-7 text-muted-foreground">
        <li>افتح واتساب على موبايلك.</li>
        <li>الأجهزة المرتبطة ← ربط جهاز.</li>
        <li>اختار الربط باستخدام رقم الهاتف بدلاً من ذلك.</li>
        <li>اكتب الكود الظاهر هنا وسيب الصفحة مفتوحة لحد ما الاتصال يتم.</li>
      </ol>
      {error && <p role="alert" className="text-sm text-warning">{error}</p>}
    </div>
  );
}

export function WhatsAppPairingMethods({ children }: { children: ReactNode }) {
  const [method, setMethod] = useState<"qr" | "phone">("qr");
  return (
    <div>
      <div className="flex flex-wrap gap-2" aria-label="طريقة ربط واتساب">
        <Button size="sm" variant={method === "qr" ? "primary" : "outline"} aria-pressed={method === "qr"} onClick={() => setMethod("qr")}>مسح QR</Button>
        <Button size="sm" variant={method === "phone" ? "primary" : "outline"} aria-pressed={method === "phone"} onClick={() => setMethod("phone")}>الربط برقم الهاتف</Button>
      </div>
      {method === "qr" ? children : <PhonePairing />}
    </div>
  );
}
