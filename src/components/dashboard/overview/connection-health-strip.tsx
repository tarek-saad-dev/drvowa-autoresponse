"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  describeOverviewConnection,
  overviewFromDerivedStatus,
  type OverviewInboundHealth,
  type OverviewWhatsAppState,
} from "@/lib/dashboard/connection-state";
import type { DerivedConnectionStatus } from "@/modules/channels/connection-status";
import type { ReceptionistStatus } from "@/lib/dashboard/receptionist-status";
import type { InboundDeliveryIssue } from "@/modules/channels/whatsapp-service";
import { cn } from "@/lib/utils/cn";
import { AppIcon } from "@/components/ui/app-icon";

type ConnectionSnapshot = {
  uiState: OverviewWhatsAppState | null;
  inboundHealth: OverviewInboundHealth;
  inboundIssue: InboundDeliveryIssue | null;
  connectionStatus: DerivedConnectionStatus | null;
  maskedPhone: string | null;
};

const toneClasses = {
  success: "border-success/35",
  warning: "border-warning/45",
  danger: "border-destructive/45",
  neutral: "border-[var(--glass-border)]",
};
const dotClasses = {
  success: "bg-success shadow-[0_0_12px_var(--success)]",
  warning: "bg-warning shadow-[0_0_12px_var(--warning)]",
  danger: "bg-destructive shadow-[0_0_12px_var(--destructive)]",
  neutral: "bg-muted-foreground",
};

export function ConnectionHealthStrip({
  initialUiState,
  initialInboundHealth,
  initialInboundIssue = null,
  status,
}: {
  initialUiState: string | null;
  initialInboundHealth: OverviewInboundHealth;
  initialInboundIssue?: InboundDeliveryIssue | null;
  status: ReceptionistStatus;
}) {
  const router = useRouter();
  const [snapshot, setSnapshot] = useState<ConnectionSnapshot>({
    uiState: (initialUiState as OverviewWhatsAppState | null) ?? null,
    inboundHealth: initialInboundHealth,
    inboundIssue: initialInboundIssue,
    connectionStatus: null,
    maskedPhone: null,
  });
  const [refreshing, setRefreshing] = useState(false);
  const lastHealth = useRef(`${snapshot.uiState}|${snapshot.inboundHealth}|${snapshot.inboundIssue}`);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    setSnapshot({
      uiState: (initialUiState as OverviewWhatsAppState | null) ?? null,
      inboundHealth: initialInboundHealth,
      inboundIssue: initialInboundIssue,
      connectionStatus: null,
      maskedPhone: null,
    });
    lastHealth.current = `${initialUiState}|${initialInboundHealth}|${initialInboundIssue}`;
  }, [initialUiState, initialInboundHealth, initialInboundIssue]);

  const refresh = useCallback(async (manual = false) => {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    if (manual) setRefreshing(true);
    try {
      const response = await fetch("/api/channels/whatsapp/status", {
        cache: "no-store",
        signal: abort.signal,
      });
      if (!response.ok) throw new Error("status unavailable");
      const data = await response.json() as {
        uiState?: OverviewWhatsAppState;
        connectionStatus?: DerivedConnectionStatus | null;
        runtime?: { inboundDelivery?: { health?: OverviewInboundHealth; issue?: InboundDeliveryIssue | null } | null } | null;
        connection?: { maskedPhone?: string | null } | null;
      };
      if (abort.signal.aborted) return;
      const nextState = data.uiState ?? null;
      const nextInbound = data.runtime?.inboundDelivery?.health ?? null;
      const nextIssue = data.runtime?.inboundDelivery?.issue ?? null;
      setSnapshot({
        uiState: nextState,
        inboundHealth: nextInbound,
        inboundIssue: nextIssue,
        connectionStatus: data.connectionStatus ?? null,
        maskedPhone: data.connection?.maskedPhone ?? null,
      });
      const healthKey = `${nextState}|${nextInbound}|${nextIssue}`;
      if (lastHealth.current !== healthKey) {
        lastHealth.current = healthKey;
        router.refresh();
      } else if (manual) {
        router.refresh();
      }
    } catch {
      if (abort.signal.aborted) return;
      // Fail closed: never keep an old green "connected" state after a failed probe.
      setSnapshot({ uiState: null, inboundHealth: null, inboundIssue: null, connectionStatus: null, maskedPhone: null });
    } finally {
      if (!abort.signal.aborted) setRefreshing(false);
    }
  }, [router]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 20_000);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      controller.current?.abort();
    };
  }, [refresh]);

  const connection = snapshot.connectionStatus
    ? overviewFromDerivedStatus(snapshot.connectionStatus, snapshot.inboundIssue)
    : describeOverviewConnection(
        snapshot.uiState,
        snapshot.inboundHealth,
        snapshot.inboundIssue,
      );
  const aiWorking = connection.canSend && status.kind === "working"
    && snapshot.inboundHealth === "healthy";
  const aiLabel = !connection.canSend
    ? "الرد التلقائي غير متاح"
    : aiWorking
      ? "الموظف الذكي نشط"
      : status.kind === "checking"
        ? "جاري فحص الموظف"
        : status.kind === "ai_paused"
          ? "الموظف متوقف مؤقتًا"
          : status.headline;
  const otherIssue = connection.tone === "success"
    && status.kind !== "working" && status.kind !== "checking";
  const displayTone = otherIssue ? status.tone : connection.tone;
  const needsAttention = displayTone === "warning" || displayTone === "danger";
  const primaryAction = !connection.canSend || snapshot.inboundHealth === "degraded"
    ? { href: "/dashboard/whatsapp", label: connection.actionLabel ?? "راجع واتساب" }
    : status.action;

  // WhatsApp connection is the product's primary health signal: it stays
  // visible on the home screen in every state. Faults get the prominent
  // banner below; healthy/unverified states get one compact line with the
  // linked number so the owner can confirm which line is connected.
  if (!needsAttention) {
    const unverified = snapshot.uiState === null && !snapshot.connectionStatus;
    // Healthy: one live glass pill over the hero scene (reference:
    // «واتساب متصل · الرد شغال»), with the linked number and the two
    // quiet actions beside it. Faults get the banner below instead.
    return (
      <section
        aria-label="حالة اتصال واتساب"
        aria-live="polite"
        className="flex flex-wrap items-center gap-x-3 gap-y-2"
      >
        <span className="drvo-live-pill">
          <span aria-hidden className={cn("drvo-live-dot", dotClasses[displayTone])} />
          {unverified
            ? "حالة واتساب غير مؤكدة"
            : connection.canSend
              ? aiWorking
                ? "واتساب متصل · الرد شغال"
                : "واتساب متصل"
              : connection.title}
          {snapshot.maskedPhone ? (
            <bdi dir="ltr" className="whitespace-nowrap font-semibold opacity-80">{snapshot.maskedPhone}</bdi>
          ) : null}
        </span>
        {!aiWorking ? (
          <span className="text-xs font-bold text-white/85 [text-shadow:0_1px_10px_rgb(0_0_0/0.7)]">{aiLabel}</span>
        ) : null}
        <span className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => void refresh(true)}
            disabled={refreshing}
            className="min-h-10 rounded-full px-3 py-2 text-xs font-bold text-white/85 transition hover:bg-white/10 hover:text-white disabled:opacity-50 [text-shadow:0_1px_10px_rgb(0_0_0/0.7)]"
            aria-label="اختبار حالة اتصال واتساب"
          >
            {refreshing ? "جاري الفحص…" : "اختبار الاتصال"}
          </button>
          <Link
            href="/dashboard/settings?whatsapp=1"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-full px-3 py-2 text-xs font-black text-[#9dffab] transition hover:bg-white/10 [text-shadow:0_1px_10px_rgb(0_0_0/0.7)]"
          >
            إدارة الربط
            <AppIcon name="arrow-left" className="h-3.5 w-3.5" />
          </Link>
        </span>
      </section>
    );
  }

  return (
    <section
      aria-label="حالة تشغيل النظام"
      aria-live="polite"
      className={cn("drvo-glass-strong rounded-[1.375rem] px-5 py-5 shadow-md sm:px-6", toneClasses[displayTone])}
    >
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex w-full min-w-0 flex-col gap-4 sm:flex-1 sm:flex-row sm:items-start">
          <span aria-hidden className={cn(
            "mt-2 h-2.5 w-2.5 shrink-0 rounded-full",
            dotClasses[displayTone],
          )} />
          <div className="min-w-0">
            <h2 className="font-display text-xl font-extrabold leading-8 sm:text-2xl">
              {aiWorking ? "كل الأنظمة تعمل بشكل طبيعي" : otherIssue ? status.headline : connection.title}
            </h2>
            <p className="mt-1.5 max-w-xl text-sm leading-7 text-foreground/85">
              {aiWorking ? "واتساب متصل، والموظف الذكي جاهز للرد على العملاء." : otherIssue ? status.detail : connection.detail}
            </p>
            {connection.canSend && !aiWorking && !otherIssue && status.kind !== "checking" && status.detail !== connection.detail ? (
              <p className="mt-1 text-xs font-semibold text-foreground/80">
                {status.detail}
              </p>
            ) : null}
            <p className="mt-2.5 text-xs font-semibold text-muted-foreground">
              واتساب: {connection.canSend ? "متصل" : "غير متاح للإرسال"} · {aiLabel}
              {snapshot.maskedPhone ? <> · الرقم المربوط: <bdi dir="ltr" className="whitespace-nowrap">{snapshot.maskedPhone}</bdi></> : null}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void refresh(true)}
            disabled={refreshing}
            className="drvo-glass min-h-11 rounded-full px-4 py-2 text-xs font-bold text-muted-foreground transition hover:text-foreground disabled:opacity-50"
            aria-label="تحديث حالة الاتصال"
          >
            {refreshing ? "جاري التحديث…" : "تحديث الحالة"}
          </button>
          {needsAttention && primaryAction ? (
            <Link
              href={primaryAction.href}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-primary px-5 py-2 text-sm font-black text-primary-foreground shadow-[0_0_22px_color-mix(in_srgb,var(--primary)_32%,transparent)] transition hover:bg-primary-hover"
            >
              {primaryAction.label}
              <AppIcon name="arrow-left" className="h-4 w-4" />
            </Link>
          ) : null}
        </div>
      </div>
    </section>
  );
}
