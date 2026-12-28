"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { normalizePairingPhone } from "@/modules/channels/pairing-phone";
import {
  formatPairingCode,
  parsePairingCodeStatus,
  runPairingCodePoll,
  type PairingCodeStatus,
} from "@/modules/channels/pairing-code";

export type ChangeNumberStarted = {
  uiState: string;
  maskedPhone: string | null;
  previousMaskedPhone: string | null;
  previousPhone: string | null;
  pairing: PairingCodeStatus | null;
  pairingWarning: string | null;
};

type Phase = "form" | "submitting" | "pairing" | "failed";

type ChangeResponse = {
  uiState?: string;
  connection?: { maskedPhone?: string | null } | null;
  previousMaskedPhone?: string | null;
  previousPhone?: string | null;
  pairing?: PairingCodeStatus | null;
  pairingWarning?: string | null;
  code?: string;
  error?: string;
};

/**
 * Change-number flow inside the WhatsApp connection scene: consequence
 * first, explicit confirmation, then live pairing (code or QR) with a
 * rollback path back to the previous number. Flowing cinematic surface —
 * a gradient seam and numbered lines, not a stack of identical boxes.
 */
export function WhatsAppChangeNumber({
  currentMaskedPhone,
  pairingInProgress,
  initialPhone = "",
  rollback = false,
  qrNode,
  onStarted,
  onClose,
}: {
  currentMaskedPhone: string | null;
  pairingInProgress: boolean;
  initialPhone?: string;
  rollback?: boolean;
  qrNode: ReactNode;
  onStarted: (result: ChangeNumberStarted) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [phone, setPhone] = useState(initialPhone);
  const [confirmed, setConfirmed] = useState(false);
  const [cancelConfirmed, setCancelConfirmed] = useState(false);
  const [needsCancelConfirm, setNeedsCancelConfirm] = useState(pairingInProgress);
  const [phase, setPhase] = useState<Phase>("form");
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [method, setMethod] = useState<"code" | "qr">("code");
  const [started, setStarted] = useState<ChangeNumberStarted | null>(null);
  const [isRollback, setIsRollback] = useState(rollback);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const normalized = normalizePairingPhone(phone.replace(/^00/, "+"));
  const canSubmit =
    phase === "form" && Boolean(normalized) && confirmed &&
    (!needsCancelConfirm || cancelConfirmed);

  async function pollPairing(initial: PairingCodeStatus | null) {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const outcome = await runPairingCodePoll({
        initial: initial ?? { state: "starting" },
        signal: controller.signal,
        fetchStatus: async () => {
          const res = await fetch("/api/channels/whatsapp/pairing-code", {
            cache: "no-store",
            signal: controller.signal,
          });
          const data: unknown = await res.json().catch(() => null);
          const status = parsePairingCodeStatus(data);
          if (!res.ok || !status) throw new Error("pairing status unavailable");
          return status;
        },
        onUpdate: (status) => {
          if (status.pairingCode) setCode(status.pairingCode);
          if (status.state === "connected") setCode(null);
        },
      });
      if (outcome.kind === "expired" || outcome.kind === "failed" || outcome.kind === "timeout") {
        setPhase("failed");
        setError(
          outcome.kind === "expired"
            ? "انتهت صلاحية كود الاقتران قبل إكمال الربط."
            : "تعذر إكمال ربط الرقم الجديد.",
        );
      }
      // connected: the parent status poll flips the scene to READY.
    } catch {
      if (!controller.signal.aborted) {
        // QR/status polling in the parent still tracks the live state.
      }
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit || !normalized) return;
    setPhase("submitting");
    setError(null);
    try {
      const res = await fetch("/api/channels/whatsapp/change-number", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phoneNumber: normalized,
          confirm: true,
          cancelInProgress: needsCancelConfirm && cancelConfirmed,
          rollback: isRollback,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as ChangeResponse;
      if (!res.ok) {
        if (data.code === "CHANGE_NUMBER_PAIRING_IN_PROGRESS") {
          setNeedsCancelConfirm(true);
          setCancelConfirmed(false);
          setPhase("form");
          setError(data.error ?? "فيه ربط شغّال دلوقتي. أكّد إلغاءه الأول.");
          return;
        }
        const failure: ChangeNumberStarted = {
          uiState: data.uiState ?? "ERROR",
          maskedPhone: null,
          previousMaskedPhone: data.previousMaskedPhone ?? currentMaskedPhone,
          previousPhone: data.previousPhone ?? null,
          pairing: null,
          pairingWarning: null,
        };
        setStarted(failure);
        // Purge/pairing failures leave replies stopped: surface rollback.
        if (data.code === "CHANGE_NUMBER_PURGE_FAILED" || data.code === "CHANGE_NUMBER_PAIRING_FAILED") {
          onStarted(failure);
          setPhase("failed");
        } else {
          setPhase("form");
        }
        setError(data.error ?? "تعذر تغيير الرقم. حاول مرة تانية.");
        return;
      }
      const result: ChangeNumberStarted = {
        uiState: data.uiState ?? "CONNECTING",
        maskedPhone: data.connection?.maskedPhone ?? null,
        previousMaskedPhone: data.previousMaskedPhone ?? currentMaskedPhone,
        previousPhone: data.previousPhone ?? null,
        pairing: data.pairing ?? null,
        pairingWarning: data.pairingWarning ?? null,
      };
      setStarted(result);
      setCode(result.pairing?.pairingCode ?? null);
      setMethod(result.pairingWarning ? "qr" : "code");
      setPhase("pairing");
      onStarted(result);
      void pollPairing(result.pairing);
    } catch {
      setPhase("form");
      setError("تعذر الاتصال بالخادم. تحقق من حالة واتساب قبل إعادة المحاولة.");
    }
  }

  function beginRollback() {
    controllerRef.current?.abort();
    setIsRollback(true);
    setPhone(started?.previousPhone ?? "");
    setConfirmed(false);
    setNeedsCancelConfirm(true);
    setCancelConfirmed(false);
    setCode(null);
    setError(null);
    setPhase("form");
  }

  return (
    <div className="relative mt-8 border-t border-white/12 pt-7" aria-label="تغيير رقم واتساب">
      <div
        aria-hidden="true"
        className="absolute inset-x-0 -top-px h-px bg-gradient-to-l from-transparent via-[var(--brand-signal)]/70 to-transparent"
      />
      <p className="text-xs font-bold tracking-wide text-[var(--brand-signal)]">
        {isRollback ? "التراجع عن تغيير الرقم" : "تغيير الرقم"}
      </p>
      <h3 className="font-display mt-2 text-2xl font-black leading-snug sm:text-3xl">
        {isRollback
          ? "ارجع لربط الرقم القديم"
          : phase === "pairing"
            ? "كمّل ربط الرقم الجديد"
            : "اربط رقم واتساب مختلف"}
      </h3>
      {currentMaskedPhone && phase === "form" ? (
        <p className="mt-2 text-xs text-muted-foreground">
          الرقم الحالي: <bdi dir="ltr" className="font-semibold text-foreground/80">{currentMaskedPhone}</bdi>
        </p>
      ) : null}

      {phase === "form" || phase === "submitting" ? (
        <form onSubmit={submit} className="mt-5">
          <label htmlFor={id} className="block text-sm font-bold">
            {isRollback ? "رقم واتساب القديم بكود الدولة" : "رقم واتساب الجديد بكود الدولة"}
          </label>
          <input
            id={id}
            type="tel"
            dir="ltr"
            autoComplete="tel"
            inputMode="tel"
            placeholder="+20 10 1234 5678"
            maxLength={30}
            value={phone}
            disabled={phase === "submitting"}
            onChange={(event) => setPhone(event.target.value)}
            aria-invalid={phone.trim() !== "" && !normalized}
            className="mt-2 min-h-12 w-full max-w-md rounded-full border border-white/15 bg-white/[0.06] px-5 py-3 text-base font-bold backdrop-blur transition-colors placeholder:text-muted-foreground focus-visible:border-[var(--brand-signal)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-signal)]/30"
            required
          />
          {phone.trim() !== "" && !normalized ? (
            <p role="alert" className="mt-2 text-xs text-warning">
              اكتب الرقم الدولي كاملًا بكود الدولة، من غير صفر البداية.
            </p>
          ) : null}

          <ol className="mt-6 max-w-2xl space-y-3 text-sm leading-7 text-muted-foreground">
            <li className="border-s-2 border-[var(--brand-signal)]/50 ps-4">
              جلسة الرقم الحالي هتتفك وتتطهّر من مشغّل واتساب، ومش هترجع إلا بربط جديد.
            </li>
            <li className="border-s-2 border-white/20 ps-4">
              المحادثات والمعرفة والموظف هيبقوا زي ما هم؛ التغيير على رقم الربط فقط.
            </li>
            <li className="border-s-2 border-white/20 ps-4">
              الرد التلقائي هيقف من لحظة التنفيذ لحد ما ربط الرقم الجديد يكتمل.
            </li>
          </ol>

          {needsCancelConfirm ? (
            <label className="mt-5 flex max-w-2xl cursor-pointer items-start gap-3 text-sm leading-6">
              <input
                type="checkbox"
                checked={cancelConfirmed}
                onChange={(event) => setCancelConfirmed(event.target.checked)}
                className="mt-1 h-4 w-4 shrink-0 accent-[var(--brand-signal)]"
              />
              <span>ألغي الربط الجاري حاليًا وأبدأ تغيير الرقم بدلًا منه.</span>
            </label>
          ) : null}
          <label className="mt-3 flex max-w-2xl cursor-pointer items-start gap-3 text-sm leading-6">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              className="mt-1 h-4 w-4 shrink-0 accent-[var(--brand-signal)]"
            />
            <span>
              فاهم إن جلسة الرقم الحالي هتتفك وتتطهّر، وإن الرد هيقف لحد اكتمال الربط الجديد.
            </span>
          </label>

          {error ? <p role="alert" className="mt-4 text-sm text-warning">{error}</p> : null}

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Button type="submit" size="lg" loading={phase === "submitting"} disabled={!canSubmit}>
              {phase === "submitting"
                ? "بنفك الجلسة القديمة وبنبدأ الربط…"
                : isRollback
                  ? "تأكيد إعادة ربط الرقم القديم"
                  : "تأكيد تغيير الرقم"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={phase === "submitting"}
              onClick={onClose}
            >
              إلغاء
            </Button>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            تغيير الرقم متاح لمالك النشاط فقط.
          </p>
        </form>
      ) : null}

      {phase === "pairing" ? (
        <div className="mt-5" aria-live="polite">
          <p className="max-w-2xl text-sm leading-7 text-muted-foreground">
            الجلسة القديمة اتفكت واتطهّرت. الرد التلقائي واقف لحد ما الربط الجديد يكتمل —
            سيب الصفحة مفتوحة وبنتابع الحالة لحظة بلحظة.
          </p>
          {started?.pairingWarning ? (
            <p role="alert" className="mt-3 text-sm text-warning">{started.pairingWarning}</p>
          ) : null}
          <div className="mt-5 flex w-fit max-w-full flex-wrap gap-1 rounded-full border border-white/15 bg-white/[0.05] p-1.5 backdrop-blur-xl" aria-label="طريقة إكمال الربط">
            <Button size="sm" variant={method === "code" ? "primary" : "outline"} aria-pressed={method === "code"} onClick={() => setMethod("code")}>
              كود الاقتران
            </Button>
            <Button size="sm" variant={method === "qr" ? "primary" : "outline"} aria-pressed={method === "qr"} onClick={() => setMethod("qr")}>
              مسح QR
            </Button>
          </div>
          {method === "code" ? (
            code ? (
              <div className="mt-6">
                <p className="text-sm font-bold">كود الربط المؤقت — متشاركوش مع أي حد</p>
                <p dir="ltr" className="drvo-data mt-2 select-all text-5xl font-black tracking-[0.18em] text-[var(--brand-signal)] [text-shadow:0_0_36px_color-mix(in_srgb,var(--brand-signal)_45%,transparent)]">
                  {formatPairingCode(code)}
                </p>
                <p className="mt-3 max-w-2xl text-xs leading-6 text-muted-foreground">
                  من واتساب على الرقم الجديد: الأجهزة المرتبطة، ثم ربط جهاز، ثم الربط باستخدام رقم الهاتف بدلًا من ذلك، واكتب الكود.
                </p>
              </div>
            ) : (
              <p className="mt-6 text-sm text-muted-foreground">بنجهز كود الاقتران…</p>
            )
          ) : (
            <div className="mt-6">{qrNode}</div>
          )}
          <button
            type="button"
            className="mt-7 text-xs font-bold text-warning underline underline-offset-4"
            onClick={beginRollback}
          >
            إلغاء والتراجع: إعادة ربط الرقم القديم
            {started?.previousMaskedPhone ? (
              <> (<bdi dir="ltr">{started.previousMaskedPhone}</bdi>)</>
            ) : null}
          </button>
        </div>
      ) : null}

      {phase === "failed" ? (
        <div className="mt-5" aria-live="polite">
          {error ? <p role="alert" className="max-w-2xl text-sm leading-7 text-warning">{error}</p> : null}
          <p className="mt-2 max-w-2xl text-sm leading-7 text-muted-foreground">
            الرد التلقائي واقف لحد ما أي ربط يكتمل. تقدر تحاول ربط الرقم الجديد تاني من
            إعادة محاولة الربط، أو تتراجع وتربط الرقم القديم.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Button type="button" size="lg" onClick={beginRollback}>
              التراجع: إعادة ربط الرقم القديم
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              إغلاق
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
