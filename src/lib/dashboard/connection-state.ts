import { inboundIssueCopy } from "@/lib/dashboard/inbound-issue-copy";
import type { InboundDeliveryIssue } from "@/modules/channels/whatsapp-service";
import {
  deriveConnectionStatus,
  type DerivedConnectionStatus,
} from "@/modules/channels/connection-status";

export type OverviewWhatsAppState =
  | "NOT_CONNECTED" | "STARTING" | "QR_REQUIRED" | "CONNECTING"
  | "READY" | "DISCONNECTED" | "LOGGED_OUT" | "ERROR"
  | "RUNTIME_DISABLED";

export type OverviewInboundHealth = "healthy" | "degraded" | "unknown" | null;

export type OverviewConnectionState = {
  title: string;
  detail: string;
  tone: "success" | "warning" | "danger" | "neutral";
  canSend: boolean;
  actionLabel: string | null;
};

/**
 * Overview adapter over the single derived connection status
 * (connection-status.ts). The overview banner is for exceptions, so
 * transient CONNECTING and probe-UNKNOWN stay quiet (neutral) here even
 * though the WhatsApp page explains them in full.
 */
export function overviewFromDerivedStatus(
  derived: DerivedConnectionStatus,
  issue?: InboundDeliveryIssue | null,
): OverviewConnectionState {
  if (derived.level === "DEGRADED" && issue) {
    const issueCopy = inboundIssueCopy(issue);
    return {
      title: issueCopy.title,
      detail: issueCopy.detail,
      tone: "warning",
      canSend: derived.canSend,
      actionLabel: "شوف السبب والحل",
    };
  }
  const actionLabel =
    derived.level === "ACTION_REQUIRED"
      ? "اربط واتساب"
      : derived.level === "DISCONNECTED"
        ? "إعادة الاتصال"
        : derived.level === "DEGRADED"
          ? "شوف السبب والحل"
          : derived.level === "CONNECTED"
            ? null
            : "حالة واتساب";
  return {
    title: derived.headlineAr,
    detail: derived.fixStepAr
      ? `${derived.reasonAr} ${derived.fixStepAr}`
      : derived.reasonAr,
    tone:
      derived.level === "CONNECTING" || derived.level === "UNKNOWN"
        ? "neutral"
        : derived.tone,
    canSend: derived.canSend,
    actionLabel,
  };
}

export function describeOverviewConnection(
  state: OverviewWhatsAppState | null,
  inbound: OverviewInboundHealth,
  issue?: InboundDeliveryIssue | null,
): OverviewConnectionState {
  const derived = deriveConnectionStatus({
    // The overview only knows the UI state; a paired row is implied by
    // every state except NOT_CONNECTED.
    dbStatus: state === "NOT_CONNECTED" || state === null ? null : "ACTIVE",
    isActive: state === "READY",
    liveState: state,
    liveReady: state === "READY",
    liveProbe: state === null ? "failed" : "ok",
    runtimeDisabled: state === "RUNTIME_DISABLED",
    inboundHealth: inbound,
    // Overview has no compatibility sample; healthy inbound is the
    // evidence that lets a READY socket read as fully connected here.
    compatibilityStatus: inbound === "healthy" ? "HEALTHY" : null,
    reliabilityEvidence: inbound === "healthy" ? "both" : null,
  });
  const view = overviewFromDerivedStatus(derived, issue);
  // Server-side runtime disablement is an exception worth a banner even
  // though the derived level is UNKNOWN.
  if (state === "RUNTIME_DISABLED") return { ...view, tone: "danger" };
  return view;
}
