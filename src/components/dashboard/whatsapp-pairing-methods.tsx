"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { normalizePairingPhone } from "@/modules/channels/pairing-phone";
import {
  formatPairingCode,
  pairingErrorMessage,
  parsePairingCodeStatus,
  runPairingCodePoll,
  PairingCodeRequestError,
  type PairingCodeStatus,
} from "@/modules/channels/pairing-code";

type Phase = "idle" | "starting" | "awaiting" | "connected" | "expired" | "failed";

async function pairingRequest(
  method: "POST" | "GET",
  signal: AbortSignal,
  phoneNumber?: string,
): Promise<PairingCodeStatus> {
  const response = await fetch("/api/channels/whatsapp/pairing-code", {
    method,
    headers: method === "POST" ? { "Content-Type": "application/json" } : undefined,
    body: method === "POST" ? JSON.stringify({ phoneNumber }) : undefined,
    cache: "no-store",
    signal,
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code =
      data && typeof data === "object" && typeof (data as { code?: unknown }).code === "string"
        ? (data as { code: string }).code
        : "PAIRING_CODE_FAILED";
    throw new PairingCodeRequestError(code, response.status);
  }
  const status = parsePairingCodeStatus(data);
  if (!status) throw new PairingCodeRequestError("PAIRING_CODE_FAILED", 502);
  return status;
}

function PhonePairing() {
  const id = useId();
  const [phone, setPhone] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const codeRef = useRef<string | null>(null);
  const generationRef = useRef(0);

  // Switching tabs or closing the panel unmounts this component: stop polling.
  useEffect(() => () => {
    generationRef.current += 1;
    controllerRef.current?.abort();
  }, []);

  const active = phase === "starting" || phase === "awaiting";

  function applyStatus(status: PairingCodeStatus) {
    if (status.state === "connected") {
      codeRef.current = null; setCode(null); setCopied(false); setError(""); setPhase("connected");
    } else if (status.state === "expired") {
      codeRef.current = null; setCode(null); setCopied(false); setPhase("expired");
      setError(pairingErrorMessage("PAIRING_CODE_EXPIRED"));
    } else if (status.state === "failed") {
      codeRef.current = null; setCode(null); setCopied(false); setPhase("failed");
      setError(pairingErrorMessage("PAIRING_CODE_FAILED"));
    } else if (status.pairingCode) {
      if (codeRef.current !== status.pairingCode) setCopied(false);
      codeRef.current = status.pairingCode;
      setCode(status.pairingCode);
      setPhase("awaiting");
    }
    // starting/idle/awaiting_code without a code yet: keep waiting.
  }

  async function requestCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active || phase === "connected") return;
    const phoneNumber = normalizePairingPhone(phone);
    if (!phoneNumber) {
      setError(pairingErrorMessage("PAIRING_PHONE_INVALID"));
      return;
    }
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const generation = ++generationRef.current;
    const current = () => generationRef.current === generation && !controller.signal.aborted;

    setError(""); codeRef.current = null; setCode(null); setCopied(false); setPhase("starting");
    try {
      const initial = await pairingRequest("POST", controller.signal, phoneNumber);
      if (!current()) return;
      const outcome = await runPairingCodePoll({
        initial,
        signal: controller.signal,
        fetchStatus: () => pairingRequest("GET", controller.signal),
        onUpdate: (status) => { if (current()) applyStatus(status); },
      });
      if (!current() || outcome.kind === "aborted") return;
      if (outcome.kind === "timeout") {
        codeRef.current = null; setCode(null); setPhase("failed");
        setError("توليد الكود أخد وقت أطول من المعتاد. اطلب كود جديد أو استخدم QR.");
      }
      // connected/expired/failed already applied via onUpdate.
    } catch (err) {
      if (!current()) return;
      codeRef.current = null; setCode(null); setCopied(false);
      if (err instanceof PairingCodeRequestError && err.code === "PAIRING_CODE_EXPIRED") {
        setPhase("expired");
      } else {
        setPhase("failed");
      }
      setError(err instanceof Error ? err.message : pairingErrorMessage(null));
    }
  }

  async function copyCode() {
    if (!code) return;
    try { await navigator.clipboard.writeText(code); setCopied(true); }
    catch { setCopied(false); }
  }

  return (
    <div className="space-y-4 py-3">
      <p className="text-sm leading-7 text-muted-foreground">اربط واتساب من غير كاميرا. اكتب رقم واتساب اللي عايز تربطه بكود الدولة.</p>
      <form onSubmit={requestCode} className="space-y-3">
        <label htmlFor={id} className="block text-sm font-bold">رقم واتساب</label>
        <input id={id} type="tel" dir="ltr" autoComplete="tel" inputMode="tel"
          placeholder="+20 10 1234 5678" maxLength={30} value={phone}
          disabled={active || phase === "connected"}
          onChange={(event) => setPhone(event.target.value)}
          className="min-h-12 w-full rounded-2xl border border-border/70 bg-card/60 px-4 py-3 text-base font-bold backdrop-blur transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25" required />
        {phase !== "awaiting" && phase !== "connected" && (
          <Button type="submit" size="sm" loading={phase === "starting"} disabled={!phone.trim()}>
            {phase === "starting"
              ? "بنجهز كود الربط…"
              : phase === "expired" || phase === "failed"
                ? "كود جديد"
                : "احصل على كود الربط"}
          </Button>
        )}
      </form>

      <div aria-live="polite">
        {phase === "starting" && (
          <p className="text-sm text-muted-foreground">بنبدأ الربط وبنجهز الكود، ثواني…</p>
        )}
        {phase === "awaiting" && code && (
          <div className="space-y-3 rounded-[1.5rem] border border-primary/40 bg-primary/[0.08] p-6 text-center shadow-[0_0_36px_color-mix(in_srgb,var(--primary)_20%,transparent)] backdrop-blur-xl">
            <p className="text-sm font-bold">كود الربط المؤقت</p>
            <p dir="ltr" className="drvo-data select-all text-4xl font-black tracking-[0.18em] text-primary sm:text-5xl">{formatPairingCode(code)}</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button variant="outline" size="sm" onClick={() => void copyCode()}>{copied ? "تم النسخ" : "نسخ الكود"}</Button>
              <p className="text-xs text-muted-foreground">بانتظار إدخال الكود في واتساب… سيب الصفحة مفتوحة.</p>
            </div>
            <p className="text-xs text-muted-foreground">الكود ده لحسابك فقط. متشاركوش مع أي حد.</p>
          </div>
        )}
        {phase === "connected" && (
          <p className="rounded-[1.5rem] border border-success/40 bg-success-soft/40 p-5 text-center font-display text-xl font-black backdrop-blur">
            تم الربط بنجاح. واتساب بقى متصل.
          </p>
        )}
      </div>

      <ol className="list-decimal space-y-1.5 rounded-[1.5rem] border border-border/50 bg-surface/35 py-4 pe-4 ps-9 text-sm leading-7 text-muted-foreground backdrop-blur">
        <li>افتح واتساب على موبايلك.</li>
        <li>الأجهزة المرتبطة، ثم ربط جهاز.</li>
        <li>اختار الربط باستخدام رقم الهاتف بدلاً من ذلك.</li>
        <li>اكتب الكود الظاهر هنا وسيب الصفحة مفتوحة لحد ما الاتصال يتم.</li>
      </ol>
      {error && <p role="alert" className="text-sm text-warning">{error}</p>}
    </div>
  );
}

export function WhatsAppPairingMethods({ children }: { children: ReactNode }) {
  const [method, setMethod] = useState<"phone" | "qr">("phone");
  return (
    <div>
      <div className="flex w-fit max-w-full flex-wrap gap-1 rounded-full border border-border/60 bg-card/50 p-1.5 backdrop-blur-xl" aria-label="طريقة ربط واتساب">
        <Button size="sm" variant={method === "phone" ? "primary" : "outline"} aria-pressed={method === "phone"} onClick={() => setMethod("phone")}>الربط برقم الهاتف</Button>
        <Button size="sm" variant={method === "qr" ? "primary" : "outline"} aria-pressed={method === "qr"} onClick={() => setMethod("qr")}>مسح QR</Button>
      </div>
      {method === "phone" ? <PhonePairing /> : children}
    </div>
  );
}
