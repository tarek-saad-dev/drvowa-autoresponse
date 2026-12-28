"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { PAIRING_WAIT_MS, PAIRING_WAIT_MESSAGE, pairingNeedsWait, pairingWaitDeadline } from "@/modules/channels/pairing-wait";
import { WhatsAppHistoryConsent } from "./whatsapp-history-consent";
import { WhatsAppPairingMethods } from "./whatsapp-pairing-methods";
import { WhatsAppChangeNumber, type ChangeNumberStarted } from "./whatsapp-change-number";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { mapUserFacingError } from "@/lib/ui/user-errors";
import { reliabilityCopy, type ReliabilityView } from "@/modules/channels/reliability-view";

type RuntimeState = "NOT_CONNECTED" | "STARTING" | "QR_REQUIRED" | "CONNECTING"
  | "READY" | "DISCONNECTED" | "LOGGED_OUT" | "ERROR" | "RUNTIME_DISABLED";
type ConnectionView = {
  uiState: RuntimeState;
  connection?: { maskedPhone?: string | null } | null;
  runtime?: {
    inboundDelivery?: { health?: "healthy" | "degraded" | "unknown" } | null;
    reliability?: ReliabilityView | null;
  } | null;
  code?: string;
  error?: string;
  message?: string | null;
};
type QrView = { qrImageDataUrl?: string | null; uiState?: RuntimeState; error?: string; code?: string };

export function SettingsWhatsAppConnection({ openInitially = false }: { openInitially?: boolean }) {
  const [view, setView] = useState<ConnectionView | null>(null);
  const [expanded, setExpanded] = useState(openInitially);
  const [qr, setQr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [historyImportEnabled, setHistoryImportEnabled] = useState(false);
  const [pairingActive, setPairingActive] = useState(false);
  const pairingDeadline = useRef(0);
  const pairingTimedOut = useRef(false);
  const [waitExpired, setWaitExpired] = useState(false);
  const pollBusy = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [lastCheckedAt, setLastCheckedAt] = useState<Date | null>(null);
  const [testing, setTesting] = useState(false);
  const [changeOpen, setChangeOpen] = useState(false);
  const [changeSeed, setChangeSeed] = useState<{ phone: string; rollback: boolean; key: number }>({ phone: "", rollback: false, key: 0 });
  const [changeNotice, setChangeNotice] = useState<string | null>(null);
  const changePending = useRef<ChangeNumberStarted | null>(null);
  const [hasChangePending, setHasChangePending] = useState(false);
  const alive = useRef(true);
  const lock = useRef(false);
  const waiting = pairingNeedsWait(view?.uiState, Boolean(qr), pairingActive);
  const shouldPoll = !waitExpired && (waiting || view?.uiState === "QR_REQUIRED");

  const refresh = useCallback(async () => {
    if (lock.current) return;
    lock.current = true;
    try {
      const res = await fetch("/api/channels/whatsapp/status", { cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as ConnectionView;
      if (!res.ok || !data.uiState) throw new Error(mapUserFacingError(data, "تعذر التحقق من اتصال واتساب."));
      if (alive.current) {
        setView(data);
        setLastCheckedAt(new Date());
        // QR is tied to a live socket generation; discard it when reconnecting.
        if (data.uiState !== "QR_REQUIRED") setQr(null);
        if (data.uiState === "READY") setError(null);
        if (data.uiState === "READY") {
          if (changePending.current) {
            changePending.current = null;
            setHasChangePending(false);
            setChangeNotice("تم ربط الرقم الجديد بنجاح، والرد التلقائي رجع يشتغل. المحادثات والمعرفة والموظف زي ما هم.");
            setChangeOpen(false);
          }
          pairingTimedOut.current = false;
          setWaitExpired(false); pairingDeadline.current = 0;
          setQr(null); setExpanded(false); setPairingActive(false);
        }
      }
    } catch {
      if (alive.current) {
        setError("مش قادرين نتحقق من حالة واتساب حاليًا.");
        // Do not display previous READY as a confirmed online state when verification fails.
        setView(null);
      }
    } finally {
      lock.current = false;
      if (alive.current) setLoading(false);
    }
  }, []);

  const refreshQr = useCallback(async () => {
    const res = await fetch("/api/channels/whatsapp/qr", { cache: "no-store" });
    const data = (await res.json().catch(() => ({}))) as QrView;
    if (!res.ok) throw new Error(mapUserFacingError(data, "تعذر تحميل QR."));
    if (!alive.current) return;
    if (data.uiState === "READY") {
      pairingTimedOut.current = false;
      setWaitExpired(false); pairingDeadline.current = 0;
      setError(null);
      setQr(null);
      setPairingActive(false);
      await refresh();
    } else if (data.qrImageDataUrl) {
      pairingTimedOut.current = false;
      setWaitExpired(false); pairingDeadline.current = 0;
      setError(null);
      setQr(data.qrImageDataUrl);
      setPairingActive(false);
      // The QR endpoint is authoritative for available pairing codes, even if
      // a preceding status request returned a transient DISCONNECTED state.
      setView((previous) => previous ? { ...previous, uiState: "QR_REQUIRED" } : { uiState: "QR_REQUIRED" });
    } else {
      setQr(null);
    }
  }, [refresh]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => { alive.current = false; };
  }, [refresh]);

  useEffect(() => {
    pairingDeadline.current = pairingWaitDeadline(pairingDeadline.current, waiting, Date.now());
    // Short polling only while pairing. Slow health refresh while connected, with no live status fabrication.
    const timer = window.setInterval(() => {
      if (busy) return;
      if (document.hidden || pollBusy.current) return;
      if (waiting && !waitExpired && pairingDeadline.current && Date.now() >= pairingDeadline.current) {
        pairingTimedOut.current = true;
        setPairingActive(false);
        setWaitExpired(true); setError(PAIRING_WAIT_MESSAGE);
        return;
      }
      pollBusy.current = true;
      void (async () => { await refresh(); if (shouldPoll) await refreshQr().catch(() => {}); })().finally(() => {pollBusy.current=false;});
    }, shouldPoll ? 2500 : 20_000);
    return () => window.clearInterval(timer);
  }, [refresh, refreshQr, shouldPoll, waiting, waitExpired, busy]);

  async function connect() {
    if (busy || pairingActive) return;
    setError(null); setBusy(true); setExpanded(true);
    pairingTimedOut.current = false;
    setWaitExpired(false);
    setQr(null);
    pairingDeadline.current = Date.now() + PAIRING_WAIT_MS;
    setPairingActive(true);
    try {
      const res = await fetch("/api/channels/whatsapp/connect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ historyImportEnabled }) });
      const data = (await res.json().catch(() => ({}))) as ConnectionView;
      if (!res.ok || !data.uiState) throw new Error(mapUserFacingError(data, "تعذر بدء ربط واتساب."));
      if (alive.current) setView(data);
      pairingDeadline.current = Date.now() + PAIRING_WAIT_MS;
      if (data.uiState === "READY") {
        setPairingActive(false);
        await refresh();
      } else if (data.uiState === "ERROR" || data.uiState === "RUNTIME_DISABLED") {
        setPairingActive(false);
        setError(mapUserFacingError(data, "تعذر بدء الربط. حاول مرة تانية."));
      } else {
        // A 200 response may still be DISCONNECTED; fetch QR and keep polling
        // while the runtime rebuilds the socket.
        void refreshQr().catch(() => {});
      }
    } catch (e) {
      setPairingActive(false);
      setError(e instanceof Error ? e.message : "تعذر بدء ربط واتساب.");
    } finally { if (alive.current) setBusy(false); }
  }

  async function testConnection() {
    if (testing || busy) return;
    setTesting(true);
    try { await refresh(); } finally { if (alive.current) setTesting(false); }
  }

  async function disconnect() {
    if (busy || !window.confirm("عايز تفك ربط واتساب؟ الربط القادم هيحتاج QR أو كود ربط جديد. المحادثات المحفوظة هتفضل موجودة.")) return;
    setError(null); setBusy(true);
    try {
      const res = await fetch("/api/channels/whatsapp/disconnect", { method: "POST", headers:{"Content-Type":"application/json"},body:JSON.stringify({unlink:true}) });
      const data = (await res.json().catch(() => ({}))) as ConnectionView;
      if (!res.ok || data.uiState!=="NOT_CONNECTED") throw new Error(mapUserFacingError(data, "تعذر تأكيد فك الربط."));
      if (alive.current) { setView(data); setQr(null); setExpanded(false); }
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر قطع الاتصال."); }
    finally { if (alive.current) setBusy(false); }
  }

  function onChangeStarted(result: ChangeNumberStarted) {
    changePending.current = result;
    setHasChangePending(true);
    setChangeNotice(null);
    setError(null);
    setWaitExpired(false);
    pairingTimedOut.current = false;
    pairingDeadline.current = Date.now() + PAIRING_WAIT_MS;
    setPairingActive(true);
    setView((previous) => ({
      ...(previous ?? { uiState: "CONNECTING" as RuntimeState }),
      uiState: (result.uiState as RuntimeState) ?? "CONNECTING",
      connection: { maskedPhone: result.maskedPhone ?? previous?.connection?.maskedPhone ?? null },
    }));
    void refreshQr().catch(() => {});
  }

  function openRollback() {
    const pending = changePending.current;
    setChangeSeed({ phone: pending?.previousPhone ?? "", rollback: true, key: Date.now() });
    setChangeOpen(true);
  }

  const ready = view?.uiState === "READY";
  const degraded = ready && view?.runtime?.inboundDelivery?.health === "degraded";
  const reliability = view?.runtime?.reliability;
  const reliabilityMessage = reliabilityCopy(reliability);
  const reliabilityWarning = Boolean(reliability?.issue) || (ready && Boolean(reliability) && reliability?.evidence !== "both");
  const connecting = pairingActive || view?.uiState === "CONNECTING" || view?.uiState === "STARTING";
  const pairing = view?.uiState === "QR_REQUIRED";
  const hasError = Boolean(error) || waitExpired || view?.uiState === "ERROR";
  const heading = loading || !view ? "جاري التحقق من واتساب" :
    hasError && !ready ? "تعذر ربط واتساب" :
    ready ? (degraded ? "واتساب متصل، والاستقبال محتاج مراجعة" : "واتساب متصل") :
    pairing ? "اختار طريقة ربط واتساب" :
    connecting ? "جاري ربط واتساب" : "واتساب غير متصل";
  return (
    <section
      className="relative isolate overflow-hidden rounded-[2rem] border border-white/10 bg-[var(--brand-ink)] p-6 text-[var(--brand-white)] shadow-[0_30px_80px_rgb(0_0_0/0.45)] [&_.text-muted-foreground]:text-white/65 sm:p-8"
      aria-label="اتصال واتساب"
    >
      {/* Scene still follows the state: QR scene while linking, first-day
          scene once connected (where disconnect lives). Decorative only. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={ready ? "/brand/employee-first-day.jpg" : "/brand/whatsapp-connect-qr.jpg"}
        alt="" aria-hidden="true"
        className="absolute inset-0 h-full w-full object-cover object-[center_35%] opacity-45" />
      <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-l from-[var(--brand-ink)] via-[var(--brand-ink)]/86 to-[var(--brand-ink)]/45" />
      <div className="relative">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
        <div className="flex min-w-0 items-center gap-4">
          <span aria-hidden className={"h-3.5 w-3.5 shrink-0 rounded-full " +
            (ready && !degraded && !hasError && !reliabilityWarning
              ? "bg-[var(--brand-signal)] shadow-[0_0_16px_var(--brand-signal)]"
              : "bg-warning shadow-[0_0_16px_color-mix(in_srgb,var(--warning)_70%,transparent)]")} />
          <div>
            <h2 className="font-display text-3xl font-black leading-tight sm:text-4xl">{heading}</h2>
            {view?.connection?.maskedPhone ? (
              <p className="mt-1 text-xs text-muted-foreground">
                الرقم المربوط: <bdi dir="ltr" className="font-semibold text-foreground/80">{view.connection.maskedPhone}</bdi>
              </p>
            ) : !loading && view ? (
              <p className="mt-1 text-xs text-muted-foreground">الرقم المربوط غير متاح للعرض حاليًا.</p>
            ) : null}
            {ready && lastCheckedAt ? (
              <p className="mt-1 text-xs text-muted-foreground" aria-live="polite">
                {`آخر فحص للاتصال: ${lastCheckedAt.toLocaleTimeString("ar-EG-u-nu-latn", { hour: "numeric", minute: "2-digit" })} — الاتصال يعمل.`}
              </p>
            ) : null}
            {degraded ? <p className="mt-1 text-xs text-warning">في مشكلة في استقبال الرسائل؛ الاتصال وحده مش ضمان وصولها.</p> : null}
            {reliabilityMessage && !hasError ? <p className={`mt-1 text-xs ${reliabilityWarning ? "text-warning" : "text-muted-foreground"}`} aria-live="polite">{reliabilityMessage}</p> : null}
          </div>
        </div>
        {!loading ? (
          <div className="flex flex-wrap items-center gap-3">
            {ready ? (
              <Button type="button" size="sm" onClick={() => void testConnection()} disabled={busy || testing}>
                {testing ? "جاري فحص الاتصال…" : "اختبار الاتصال"}
              </Button>
            ) : !hasError && !connecting && !pairing && view?.uiState !== "RUNTIME_DISABLED" ? (
              <Button type="button" size="lg" onClick={() => void connect()} disabled={busy}>{busy ? "جاري الربط..." : "ربط واتساب"}</Button>
            ) : hasError && view?.uiState !== "RUNTIME_DISABLED" ? (
              <Button type="button" size="lg" onClick={() => void connect()} disabled={busy || pairingActive}>إعادة محاولة الربط</Button>
            ) : view?.uiState === "RUNTIME_DISABLED" ? (
              <Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={busy}>إعادة التحقق</Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="lg"
              aria-expanded={changeOpen}
              disabled={busy || view?.uiState === "RUNTIME_DISABLED"}
              onClick={() => {
                setChangeSeed({ phone: "", rollback: false, key: Date.now() });
                setChangeOpen(!changeOpen);
              }}
              className="border-[var(--brand-signal)]/50 text-[var(--brand-signal)] hover:bg-[var(--brand-signal)]/10"
            >
              تغيير الرقم
            </Button>
          </div>
        ) : null}
      </div>
      {changeNotice ? (
        <p role="status" className="mt-5 border-s-2 border-[var(--brand-signal)] ps-4 text-sm font-bold leading-7 text-[var(--brand-signal)]">
          {changeNotice}
        </p>
      ) : null}
      {changeOpen && !loading ? (
        <WhatsAppChangeNumber
          key={changeSeed.key}
          currentMaskedPhone={view?.connection?.maskedPhone ?? null}
          pairingInProgress={connecting || pairing}
          initialPhone={changeSeed.phone}
          rollback={changeSeed.rollback}
          qrNode={
            qr ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={qr} alt="QR ربط واتساب" className="h-60 w-60 rounded-[1.5rem] bg-white p-3 shadow-[0_0_44px_color-mix(in_srgb,var(--brand-signal)_35%,transparent)] ring-1 ring-white/40" />
            ) : (
              <p className="text-sm text-muted-foreground">بنجهز رمز QR… سيب الصفحة مفتوحة، الرمز بيتجدد تلقائيًا.</p>
            )
          }
          onStarted={onChangeStarted}
          onClose={() => setChangeOpen(false)}
        />
      ) : null}
      {!loading && !changeOpen && !ready && !connecting && !pairing && view?.uiState !== "RUNTIME_DISABLED" ? (
        <WhatsAppHistoryConsent enabled={historyImportEnabled} onChange={setHistoryImportEnabled} disabled={busy} />
      ) : null}
      {(connecting || pairing) && !waitExpired && !changeOpen ? (
        <div className="mt-6 rounded-[1.5rem] border border-white/12 bg-white/[0.05] p-5 backdrop-blur-xl sm:p-6">
          {pairing ? (
            <WhatsAppPairingMethods>
              <p className="mt-3 text-xs text-muted-foreground">من واتساب: الأجهزة المرتبطة، ثم ربط جهاز، وبعدها امسح الكود.</p>
              {qr ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={qr} alt="QR ربط واتساب" className="mx-auto mt-4 h-60 w-60 rounded-[1.5rem] bg-white p-3 shadow-[0_0_44px_color-mix(in_srgb,var(--brand-signal)_35%,transparent)] ring-1 ring-white/40" />
              ) : <p className="mt-3 text-sm text-muted-foreground">بنجهز رمز QR…</p>}
            </WhatsAppPairingMethods>
          ) : <p className="text-xs text-muted-foreground">بنتأكد من الاتصال...</p>}
          <button type="button" className="mt-3 text-xs text-muted-foreground underline hover:text-foreground"
            onClick={() => setExpanded(!expanded)}> {expanded ? "إخفاء تفاصيل الربط" : "تفاصيل الربط"} </button>
          {expanded ? <p className="mt-2 text-xs text-muted-foreground">سيب الصفحة مفتوحة أثناء الربط. الرمز بيتجدد تلقائيًا.</p> : null}
        </div>
      ) : null}
      {!loading && ready ? (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-[1.5rem] border border-destructive/30 bg-destructive/10 p-5 backdrop-blur-xl">
          <p className="text-xs leading-6 text-muted-foreground">
            فصل واتساب يوقف الرد التلقائي فورًا، والربط بعده هيحتاج QR أو كود جديد. المحادثات المحفوظة هتفضل موجودة.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => void disconnect()} disabled={busy}
            className="border-destructive/40 text-destructive hover:bg-destructive/10">
            فصل واتساب
          </Button>
        </div>
      ) : null}
      {error || view?.uiState === "ERROR" ? <div className="mt-3"><Alert variant="warning">{error ?? mapUserFacingError({code: view?.code ?? "WHATSAPP_START_FAILED"}, "تعذر بدء الربط.")}</Alert><button type="button" disabled={busy} className="mt-2 text-xs font-bold text-primary underline disabled:opacity-50" onClick={() => { void refresh().then(() => refreshQr()).catch(() => {}); }}>تحقق من حالة الاتصال</button>{hasChangePending ? <button type="button" className="mt-2 ms-4 text-xs font-bold text-warning underline" onClick={openRollback}>التراجع: إعادة ربط الرقم القديم</button> : null}</div> : null}
      </div>
    </section>
  );
}
