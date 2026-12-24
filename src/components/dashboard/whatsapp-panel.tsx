"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { WhatsAppHistoryConsent } from "./whatsapp-history-consent";
import { WhatsAppPairingMethods } from "./whatsapp-pairing-methods";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { mapUserFacingError } from "@/lib/ui/user-errors";
import { PAIRING_WAIT_MS, PAIRING_WAIT_MESSAGE, pairingNeedsWait, pairingWaitDeadline } from "@/modules/channels/pairing-wait";
import { inboundIssueCopy } from "@/lib/dashboard/inbound-issue-copy";
import type { InboundDeliveryIssue } from "@/modules/channels/whatsapp-service";
import { reliabilityCopy, type ReliabilityView } from "@/modules/channels/reliability-view";
import type { DerivedConnectionStatus } from "@/modules/channels/connection-status";

type UiState =
  | "NOT_CONNECTED"
  | "STARTING"
  | "QR_REQUIRED"
  | "CONNECTING"
  | "READY"
  | "DISCONNECTED"
  | "LOGGED_OUT"
  | "ERROR"
  | "RUNTIME_DISABLED";

type InboundDeliveryPayload = {
  running: boolean;
  pending: number;
  quarantined: number;
  lastDeliveryAt: string | null;
  lastErrorCode: string | null;
  health: "healthy" | "degraded" | "unknown";
  issue?: InboundDeliveryIssue | null;
};

type ConnectionPayload = {
  uiState: UiState;
  message?: string | null;
  connection: {
    channelConnectionId: string;
    status: string;
    isActive: boolean;
    displayName?: string | null;
    maskedPhone?: string | null;
  } | null;
  runtime: {
    state: string | null;
    ready: boolean;
    qrAvailable: boolean;
    lastErrorCode: string | null;
    inboundDelivery?: InboundDeliveryPayload | null;
    reliability?: ReliabilityView | null;
  } | null;
  /** Customer-safe only — never includes Baileys technical counters. */
  compatibility?: {
    status: "UNKNOWN" | "HEALTHY" | "SUSPECT" | "DEGRADED_CRYPTO" | null;
    messageAr: string | null;
  } | null;
  /** Single derived status from the server; the only headline shown. */
  connectionStatus?: DerivedConnectionStatus | null;
};

const ACTIVE_POLL_STATES: UiState[] = [
  "STARTING",
  "QR_REQUIRED",
  "CONNECTING",
];

function stateLabel(state: UiState): string {
  switch (state) {
    case "NOT_CONNECTED":
      return "غير مربوط";
    case "STARTING":
      return "جاري البدء";
    case "QR_REQUIRED":
      return "امسح رمز QR";
    case "CONNECTING":
      return "جارٍ الاتصال";
    case "READY":
      return "متصل";
    case "DISCONNECTED":
      return "انقطع الاتصال";
    case "LOGGED_OUT":
      return "انتهت الجلسة";
    case "RUNTIME_DISABLED":
      return "الربط غير متاح مؤقتاً";
    case "ERROR":
      return "خطأ في الاتصال";
    default:
      return "حالة غير معروفة";
  }
}

function derivedBadgeLabel(status: DerivedConnectionStatus): string {
  switch (status.level) {
    case "CONNECTED":
      return "متصل وشغال";
    case "CONNECTED_UNVERIFIED":
      return "متصل — بنتحقق من الاستقبال";
    case "DEGRADED":
      return "متصل — في مشكلة استقبال";
    case "CONNECTING":
      return "جارٍ إعادة الاتصال";
    case "ACTION_REQUIRED":
      return "محتاج إعادة ربط";
    case "DISCONNECTED":
      return "مفصول";
    case "NOT_CONNECTED":
      return "غير مربوط";
    case "UNKNOWN":
      return "الحالة غير مؤكدة";
  }
}

function stateExplanation(
  state: UiState,
  compatibilityMessageAr?: string | null,
): string {
  if (state === "READY" && compatibilityMessageAr) {
    return compatibilityMessageAr;
  }
  switch (state) {
    case "NOT_CONNECTED":
      return "لم يتم ربط رقم واتساب بعد لهذه المساحة.";
    case "STARTING":
      return "نجهّز الاتصال. انتظر لحظات دون إغلاق الصفحة.";
    case "QR_REQUIRED":
      return "امسح الرمز من هاتفك لإكمال الربط. الرمز يتجدد تلقائياً إذا انتهت صلاحيته.";
    case "CONNECTING":
      return "تم مسح الرمز وجارٍ تأكيد الاتصال.";
    case "READY":
      return "واتساب متصل وجاهز لاستقبال وإرسال الرسائل.";
    case "DISCONNECTED":
      return "انقطع الاتصال. يمكنك إعادة الربط بأمان.";
    case "LOGGED_OUT":
      return "انتهت جلسة واتساب من الهاتف. يلزم ربط جديد يدوياً.";
    case "RUNTIME_DISABLED":
      return "الربط غير متاح مؤقتاً. بيانات مساحتك محفوظة.";
    case "ERROR":
      return "حدث خطأ أثناء الاتصال. يمكنك المحاولة مرة أخرى.";
    default:
      return "";
  }
}

function formatRelativeAr(iso: string | null | undefined, nowMs: number): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const diffSec = Math.max(0, Math.floor((nowMs - t) / 1000));
  if (diffSec < 60) return "الآن";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `منذ ${mins} دقيقة`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `منذ ${hours} ساعة`;
  const days = Math.floor(hours / 24);
  return `منذ ${days} يوم`;
}

function badgeVariant(
  state: UiState,
  inboundDegraded: boolean,
): "default" | "success" | "warning" | "muted" {
  if (state === "READY" && inboundDegraded) return "warning";
  if (state === "READY") return "success";
  if (state === "QR_REQUIRED" || state === "STARTING" || state === "CONNECTING") {
    return "warning";
  }
  if (state === "ERROR" || state === "LOGGED_OUT") return "muted";
  return "default";
}

function sanitizePanelMessage(message: string | null | undefined): string | null {
  if (!message?.trim()) return null;
  return mapUserFacingError({ error: message }, message);
}

export function WhatsAppConnectionPanel({
  initial,
}: {
  initial: ConnectionPayload;
}) {
  const [view, setView] = useState<ConnectionPayload>(initial);
  const [qrImageDataUrl, setQrImageDataUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [historyImportEnabled, setHistoryImportEnabled] = useState(false);
  const [pairingActive, setPairingActive] = useState(false);
  const pairingDeadline = useRef(0);
  const [waitExpired, setWaitExpired] = useState(false);
  const pollBusy = useRef(false);
  const waiting = pairingNeedsWait(view.uiState, Boolean(qrImageDataUrl), pairingActive);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const refreshStatus = useCallback(async () => {
    const res = await fetch("/api/channels/whatsapp/status", {
      cache: "no-store",
    });
    const data = (await res.json()) as ConnectionPayload & {
      error?: string;
      code?: string;
    };
    if (!res.ok) {
      throw new Error(
        mapUserFacingError(data, "تعذر تحديث حالة واتساب."),
      );
    }
    if (mounted.current) {
      setView(data);
      if (data.uiState !== "QR_REQUIRED") setQrImageDataUrl(null);
      if (data.uiState === "READY") {
        setError(null); setWaitExpired(false); pairingDeadline.current=0;
        setQrImageDataUrl(null);
        setPairingActive(false);
      }
    }
    return data;
  }, []);

  const refreshQr = useCallback(async () => {
    const res = await fetch("/api/channels/whatsapp/qr", { cache: "no-store" });
    const data = (await res.json()) as {
      uiState: UiState;
      qrImageDataUrl?: string | null;
      qrAvailable?: boolean;
      error?: string;
      code?: string;
      message?: string | null;
    };
    if (!res.ok) {
      throw new Error(mapUserFacingError(data, "تعذر جلب رمز QR."));
    }
    if (!mounted.current) return data;
    if (data.uiState === "READY") {
      setWaitExpired(false); pairingDeadline.current=0;
      setError(null);
      setQrImageDataUrl(null);
      setPairingActive(false);
      setView((prev) => ({ ...prev, uiState: "READY", connectionStatus: null }));
      return data;
    }
    if (!data.qrImageDataUrl) setQrImageDataUrl(null);
    if (data.qrImageDataUrl) {
      setWaitExpired(false); pairingDeadline.current=0;
      setError(null);
      setQrImageDataUrl(data.qrImageDataUrl);
      setPairingActive(false);
    }
    setView((prev) => ({
      ...prev,
      uiState: data.qrImageDataUrl ? "QR_REQUIRED" : data.uiState,
      message: data.message ?? prev.message,
      connectionStatus: null,
    }));
    return data;
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const status = await refreshStatus();
        if (status.uiState === "QR_REQUIRED") {
          await refreshQr();
        }
      } catch {
        // Keep SSR initial state if refresh fails.
      }
    })();
  }, [refreshStatus, refreshQr]);

  // Refresh reception telemetry without re-pairing when the socket is READY.
  useEffect(() => {
    if (view.uiState !== "READY") return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshStatus().catch(() => undefined);
      }
    }, 20_000);
    return () => window.clearInterval(id);
  }, [view.uiState, refreshStatus]);

  useEffect(() => {
    pairingDeadline.current = pairingWaitDeadline(pairingDeadline.current, waiting, Date.now());
    if (!pairingActive && !ACTIVE_POLL_STATES.includes(view.uiState)) return;
    const id = window.setInterval(() => {
      if (busy) return;
      if (document.hidden || pollBusy.current) return;
      if (waiting && !waitExpired && pairingDeadline.current && Date.now() >= pairingDeadline.current) {
        setPairingActive(false);
        setWaitExpired(true); setError(PAIRING_WAIT_MESSAGE);
        return;
      }
      pollBusy.current=true;
      void (async () => {
        try {
          const status = await refreshStatus();
          if (pairingActive || status.uiState === "QR_REQUIRED") {
            await refreshQr();
          }
          if (status.uiState === "READY") setQrImageDataUrl(null);
        } catch {
          // Temporary runtime delay: keep checking until the deadline.
        } finally { pollBusy.current=false; }
      })();
    }, waitExpired ? 20_000 : 2500);
    return () => window.clearInterval(id);
  }, [view.uiState, pairingActive, refreshStatus, refreshQr, busy, waiting, waitExpired]);

  async function connect() {
    if (busy || pairingActive) return;
    setBusy(true);
    setError(null);
    setQrImageDataUrl(null);
    setWaitExpired(false);
    pairingDeadline.current = Date.now() + PAIRING_WAIT_MS;
    setPairingActive(true);
    try {
      const res = await fetch("/api/channels/whatsapp/connect", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ historyImportEnabled }),
      });
      const data = (await res.json()) as ConnectionPayload & {
        error?: string;
        code?: string;
      };
      if (!res.ok || !data.uiState) {
        throw new Error(mapUserFacingError(data, "تعذر بدء الربط."));
      }
      setView(data);
      pairingDeadline.current = Date.now() + PAIRING_WAIT_MS;
      if (data.uiState === "READY") {
        setPairingActive(false);
      } else if (data.uiState === "ERROR" || data.uiState === "RUNTIME_DISABLED") {
        setPairingActive(false);
        setError(mapUserFacingError(data, "تعذر بدء الربط. جرّب مرة تانية."));
      } else {
        // Always probe QR after Connect, including a transient DISCONNECTED
        // runtime response; polling continues for up to one minute.
        void refreshQr().catch(() => undefined);
      }
    } catch (err) {
      setPairingActive(false);
      setError(
        err instanceof Error
          ? mapUserFacingError({ error: err.message }, "تعذر بدء الربط.")
          : "تعذر بدء الربط.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function disconnect(unlink=false) {
    if(busy || (unlink && !window.confirm("عايز تفك ربط واتساب؟ الربط القادم هيحتاج QR أو كود ربط جديد. المحادثات المحفوظة هتفضل موجودة."))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/channels/whatsapp/disconnect", {
        method: "POST", headers:{"Content-Type":"application/json"},body:JSON.stringify({unlink}),
      });
      const data = (await res.json()) as ConnectionPayload & {
        error?: string;
        code?: string;
      };
      if (!res.ok || (unlink && data.uiState!=="NOT_CONNECTED")) {
        throw new Error(mapUserFacingError(data, "تعذر تأكيد فك الربط."));
      }
      setView(data);
      setQrImageDataUrl(null);
    } catch (err) {
      setError(
        err instanceof Error
          ? mapUserFacingError({ error: err.message }, "تعذر إيقاف الاتصال.")
          : "تعذر إيقاف الاتصال.",
      );
    } finally {
      setBusy(false);
    }
  }

  const state = view.uiState;
  const panelMessage = sanitizePanelMessage(view.message);
  const inbound = view.runtime?.inboundDelivery ?? null;
  const socketConnected = state === "READY";
  const inboundDegraded = socketConnected && inbound?.health === "degraded";
  const reliability = view.runtime?.reliability;
  const reliabilityMessage = reliabilityCopy(reliability);
  const reliabilityWarning = Boolean(reliability?.issue);
  const unverified = socketConnected && reliability?.evidence !== "both" && Boolean(reliability);
  const inboundUnknown = socketConnected && (!inbound || inbound.health === "unknown");
  const inboundProblem = inboundIssueCopy(inbound?.issue);
  const inboundLabel = inboundDegraded
    ? inboundProblem.title
    : inboundUnknown ? "غير مؤكد" : "شغال";
  const lastDeliveryRelative = formatRelativeAr(
    inbound?.lastDeliveryAt ?? null,
    nowMs,
  );
  const compatibilityMessageAr = view.compatibility?.messageAr ?? null;
  const derived = view.connectionStatus ?? null;
  const explanation = derived
    ? derived.reasonAr
    : stateExplanation(state, compatibilityMessageAr);

  return (
    <div className="space-y-5">
      <section
        className={`relative isolate overflow-hidden rounded-[2rem] border border-white/10 bg-[var(--brand-ink)] p-6 text-[var(--brand-white)] shadow-[0_30px_80px_rgb(0_0_0/0.45)] [&_.text-muted-foreground]:text-white/65 sm:p-8 ${
          state === "READY" && (inboundDegraded || reliabilityWarning || unverified)
            ? "ring-1 ring-warning/40"
            : state === "READY"
              ? "ring-1 ring-[var(--brand-signal)]/40"
              : ""
        }`}
      >
        {/* Scene still follows the state; decorative only. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={state === "READY" ? "/brand/employee-first-day.jpg" : "/brand/whatsapp-connect-qr.jpg"}
          alt="" aria-hidden="true"
          className="absolute inset-0 h-full w-full object-cover object-[center_35%] opacity-45" />
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-l from-[var(--brand-ink)] via-[var(--brand-ink)]/86 to-[var(--brand-ink)]/45" />
        <div className="relative flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={badgeVariant(state, inboundDegraded || reliabilityWarning || unverified)}>
                {derived ? derivedBadgeLabel(derived) : stateLabel(state)}
              </Badge>
              {view.connection?.maskedPhone ? (
                <span className="text-xs font-bold text-muted-foreground" dir="ltr">
                  {view.connection.maskedPhone}
                </span>
              ) : null}
            </div>
            <h2 className="mt-3 font-display text-4xl font-black leading-tight sm:text-5xl">
              {derived
                ? derived.headlineAr
                : state === "READY"
                  ? inboundDegraded
                    ? inboundProblem.title
                    : "واتساب متصل"
                  : state === "QR_REQUIRED"
                    ? "امسح QR من موبايلك"
                    : state === "CONNECTING" || state === "STARTING"
                      ? "بنكمل الربط"
                      : "وصّل رقم واتساب"}
            </h2>
            <p className="mt-2 max-w-2xl text-sm leading-7 text-muted-foreground">
              {derived
                ? explanation
                : inboundDegraded ? inboundProblem.detail : inboundUnknown
                  ? "واتساب متصل، لكن لسه ما قدرناش نتأكد من فحص استقبال الرسائل."
                  : explanation}
            </p>
            {derived?.fixStepAr ? (
              <p className="mt-2 max-w-2xl text-sm font-semibold leading-7 text-foreground">
                خطوة الإصلاح: {derived.fixStepAr}
              </p>
            ) : null}
            {derived?.checkedAt ? (
              <p className="mt-1 text-xs text-muted-foreground">
                آخر فحص حي: {formatRelativeAr(derived.checkedAt, nowMs) ?? "—"}
                {derived.sinceAt
                  ? ` · الحالة دي من ${formatRelativeAr(derived.sinceAt, nowMs) ?? "—"}`
                  : ""}
              </p>
            ) : null}
            {!derived && reliabilityMessage ? (
              <p className={`mt-2 text-sm leading-6 ${reliabilityWarning ? "text-warning" : "text-muted-foreground"}`} aria-live="polite">{reliabilityMessage}</p>
            ) : null}
          </div>

          <div aria-hidden="true" className="grid h-16 w-16 shrink-0 place-items-center rounded-full border border-[var(--brand-signal)]/40 bg-white/[0.06] text-2xl text-[var(--brand-signal)] shadow-[0_0_28px_color-mix(in_srgb,var(--brand-signal)_30%,transparent)] backdrop-blur sm:h-20 sm:w-20">
            {state === "READY" ? "✓" : state === "QR_REQUIRED" ? "▦" : "◉"}
          </div>
        </div>
      </section>

      {error ? (
        <Alert variant="error" aria-live="polite">
          {error}
        </Alert>
      ) : null}
      {panelMessage && state !== "READY" ? (
        <Alert variant={state === "RUNTIME_DISABLED" ? "warning" : "error"}>
          {panelMessage}
        </Alert>
      ) : null}

      {["NOT_CONNECTED", "DISCONNECTED", "LOGGED_OUT", "ERROR"].includes(state) && !pairingActive ? (
        <WhatsAppHistoryConsent enabled={historyImportEnabled} onChange={setHistoryImportEnabled} disabled={busy} />
      ) : null}
      {state === "NOT_CONNECTED" || state === "DISCONNECTED" ? (
        <section>
          <div>
            <h2 className="font-display text-3xl font-black">الربط بياخد أقل من دقيقة</h2>
            <p>
              اربط واتساب بمسح QR أو برقم الهاتف من غير كاميرا.
            </p>
          </div>
          <div>
            <div className="grid gap-3 sm:grid-cols-3">
              {[
                ["1", "افتح واتساب", "من موبايل رقم البيزنس"],
                ["2", "الأجهزة المرتبطة", "اختار ربط جهاز جديد"],
                ["3", "اختار طريقة الربط", "QR أو كود برقم الهاتف"],
              ].map(([number, title, description]) => (
                <div key={number} className="rounded-[1.5rem] border border-border/50 bg-card/45 p-5 backdrop-blur-xl">
                  <span className="grid h-8 w-8 place-items-center rounded-full bg-primary text-xs font-bold text-primary-foreground">
                    {number}
                  </span>
                  <p className="mt-3 text-sm font-bold">{title}</p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">{description}</p>
                </div>
              ))}
            </div>
            <Button
              size="lg"
              className="mt-5 w-full sm:w-auto sm:min-w-44"
              onClick={() => void connect()}
              disabled={busy || pairingActive}
              loading={busy}
            >
              {busy || pairingActive
                ? "جاري تجهيز الربط..."
                : state === "DISCONNECTED"
                  ? "اربط واتساب تاني"
                  : "ابدأ ربط واتساب"}
            </Button>
          </div>
        </section>
      ) : null}

      {pairingActive && (state === "NOT_CONNECTED" || state === "DISCONNECTED" || state === "LOGGED_OUT") ? (
        <Alert variant="info" aria-live="polite">
          بنعيد تشغيل اتصال واتساب وبنستنى QR يظهر. لو الاتصال اتأخر هتقدر تعيد المحاولة.
        </Alert>
      ) : null}

      {state === "STARTING" || state === "CONNECTING" ? (
        <section>
          <div className="py-10 text-center">
            <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-primary/10 text-2xl text-primary">
              …
            </div>
            <p className="mt-4 text-lg font-bold">{waitExpired ? "الاتصال اتأخر" : "بنجّهز الاتصال"}</p>
            {waitExpired && <div className="mt-4 flex flex-wrap justify-center gap-2"><Button onClick={() => void connect()} disabled={busy}>إعادة محاولة الربط</Button><Button variant="outline" onClick={() => void refreshStatus().catch(() => {})} disabled={busy}>تحقق من الحالة</Button></div>}
            <p className="mt-2 text-sm text-muted-foreground">{explanation}</p>
          </div>
        </section>
      ) : null}

      {state === "QR_REQUIRED" ? (
        <section className="overflow-hidden rounded-[2rem] border border-border/60 bg-card/50 shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] backdrop-blur-xl">
          <div className="p-6 sm:p-8">
            <WhatsAppPairingMethods>
              <div className="mt-4 grid gap-6 lg:grid-cols-[1fr_auto] lg:items-center">
            <div>
              <p className="text-xs font-bold text-primary">الخطوة الأخيرة</p>
              <h3 className="mt-1 font-display text-3xl font-black">امسح الكود من واتساب</h3>
              <div className="mt-4 space-y-2 text-sm leading-7 text-muted-foreground">
                <p>1. افتح واتساب على الموبايل.</p>
                <p>2. ادخل على الأجهزة المرتبطة.</p>
                <p>3. اضغط ربط جهاز ووجّه الكاميرا للكود.</p>
              </div>
              <p className="mt-4 text-xs leading-5 text-muted-foreground">
                لو الكود انتهت صلاحيته هيتجدد تلقائيًا. متقفلش الصفحة أثناء المسح.
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Button variant="ghost" onClick={() => void disconnect()} disabled={busy}>
                  إلغاء الربط
                </Button>
                {error && !qrImageDataUrl ? (
                  <Button variant="outline" onClick={() => void connect()} disabled={busy}>
                    إعادة محاولة QR
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="mx-auto w-fit rounded-[1.5rem] bg-white p-3 shadow-[0_0_44px_color-mix(in_srgb,var(--primary)_35%,transparent)] ring-1 ring-white/40 sm:p-4">
              {qrImageDataUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={qrImageDataUrl}
                  alt="رمز QR لربط واتساب"
                  className="h-64 w-64 max-w-full rounded-xl bg-white"
                />
              ) : (
                <div className="grid h-64 w-64 max-w-full place-items-center rounded-xl bg-white text-sm font-semibold text-muted-foreground">
                  بنجهز QR…
                </div>
              )}
            </div>
              </div>
            </WhatsAppPairingMethods>
          </div>
        </section>
      ) : null}

      {state === "READY" ? (
        <div className="grid gap-4 lg:grid-cols-[1fr_.7fr]">
          <section>
            <div>
              <h2 className="font-display text-2xl font-black">حالة الاستقبال</h2>
              <p>
                أهم حاجة تعرفها: هل الرسائل داخلة للسيستم بشكل طبيعي؟
              </p>
            </div>
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-4 rounded-[1.5rem] border border-border/50 bg-card/45 p-5 backdrop-blur-xl">
                <div>
                  <p className="text-xs font-bold text-muted-foreground">استقبال الرسائل</p>
                  <p className="mt-1 text-sm font-bold">
                    {inboundLabel}
                  </p>
                </div>
                <span className={`h-3 w-3 shrink-0 rounded-full ${inboundDegraded ? "bg-warning" : inboundUnknown ? "bg-muted-foreground" : "bg-success"}`} />
              </div>

              {lastDeliveryRelative ? (
                <div className="rounded-[1.5rem] border border-border/50 bg-card/45 p-5 backdrop-blur-xl">
                  <p className="text-xs font-bold text-muted-foreground">آخر رسالة وصلت</p>
                  <p className="mt-1 text-sm font-bold">{lastDeliveryRelative}</p>
                </div>
              ) : null}

              {inboundDegraded ? (
                <div className="space-y-3 rounded-xl border border-warning/30 bg-warning-soft/25 p-4">
                  <p className="text-sm font-bold text-warning">{inboundProblem.title}</p>
                  <p className="text-sm leading-6 text-foreground">{inboundProblem.detail}</p>
                  <p className="text-xs leading-6 text-muted-foreground">{inboundProblem.nextStep}</p>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      setBusy(true);
                      setError(null);
                      void refreshStatus().catch(() => {
                        setError("تعذّر فحص الاستقبال حاليًا. حاول مرة تانية.");
                      }).finally(() => setBusy(false));
                    }}
                  >
                    {busy ? "بنراجع الحالة..." : "إعادة فحص الاستقبال"}
                  </Button>
                </div>
              ) : inboundUnknown || reliabilityWarning || unverified ? (
                <Alert variant="info">
                  {reliabilityMessage ?? "الاتصال شغّال، لكن ما عندناش نتيجة مؤكدة لفحص الرسائل حاليًا. جرّب إرسال رسالة من رقم تاني وتأكد إنها ظهرت في المحادثات."}
                </Alert>
              ) : (
                <Alert variant="success">
                  اتصال واتساب وخدمة استقبال الرسائل جاهزين حسب آخر فحص.
                </Alert>
              )}
            </div>
          </section>

          <section>
            <div>
              <h2 className="font-display text-2xl font-black">إدارة الاتصال</h2>
              <p>
                مش محتاج تعمل حاجة طول ما الحالة فوق شغالة.
              </p>
            </div>
            <div>
              <Button
                variant="outline"
                onClick={() => void disconnect(true)}
                disabled={busy}
                className="w-full"
              >
                {busy ? "جاري التنفيذ..." : "فك الربط"}
              </Button>
              <p className="mt-3 text-center text-[11px] leading-5 text-muted-foreground">
                الربط القادم هيحتاج QR جديد. المحادثات المحفوظة هتفضل موجودة.
              </p>
            </div>
          </section>
        </div>
      ) : null}

      {state === "LOGGED_OUT" ? (
        <section>
          <div className="space-y-4 py-6">
            <Alert variant="error">{explanation}</Alert>
            <Button onClick={() => void connect()} disabled={busy}>
              اربط واتساب من جديد
            </Button>
          </div>
        </section>
      ) : null}

      {state === "RUNTIME_DISABLED" ? (
        <Alert variant="warning">{explanation}</Alert>
      ) : null}

      {state === "ERROR" ? (
        <section>
          <div className="space-y-4 py-6">
            <Alert variant="error">{explanation}</Alert>
            <Button onClick={() => void connect()} disabled={busy}>
              جرّب الربط تاني
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
