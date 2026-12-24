/**
 * Canonical business metrics — ONE definition + ONE query source shared by
 * the client dashboard, the Inbox counts, the billing/usage surfaces and
 * the platform-admin per-business list.
 *
 * Why: the 2026-12-22 audit found contradictory numbers (dashboard
 * "0 needs reply / 0 escalations / 22 AI" vs Inbox "2 needs review" vs
 * billing "43 AI replies / 1,194 WhatsApp outbound"). Each surface counted
 * a different thing under a similar label, and the dashboard queue cards
 * were period-filtered, so stuck cases from a previous month vanished.
 *
 * Definitions (the contract every surface must label honestly):
 *
 * - needsReplyConversations (LIVE, no period): distinct privacy-visible
 *   conversations that need a human reply right now = Inbox review queue
 *   (human-owned new inbound, open escalation needing attention, safety
 *   pause, failed/stalled AI reply within 24h) UNION Pulse signals still
 *   in NEEDS_REPLY with no open escalation owning the chat.
 *   Predicate: NEEDS_REPLY_PREDICATE_SQL (messaging/inbox-review-sql).
 * - openEscalations (LIVE, no period): distinct privacy-visible
 *   conversations with an unresolved escalation (OPEN/ACKNOWLEDGED).
 *   Distinct conversations, not rows, so it matches the Inbox follow-up
 *   list even if legacy duplicate rows exist.
 * - usage.aiReplies / usage.whatsappOutbound (BILLING counter, current
 *   UTC calendar month): TblUsagePeriodCounter quantity — the exact
 *   number quota enforcement and the billing page use. AI replies count
 *   reserved/consumed/uncertain AI-reply quota; WhatsApp outbound counts
 *   every quota-charged outbound (AI, manual, campaign, OTP, hold,
 *   integration), including sends not stored as chat messages. It is a
 *   billing counter, NOT a count of stored messages.
 * - periodActivity.aiRepliesSent / aiConversations /
 *   whatsappOutboundSent (selected dashboard period, business timezone):
 *   stored, non-historical, privacy-visible outbound messages. This is
 *   activity, not billing: it excludes campaign/OTP sends that are not
 *   stored in a conversation, so it can differ from the usage counter.
 * - responseTime (selected period): for AI reply jobs SENT in the period,
 *   seconds from the trigger customer message receipt to job completion
 *   (customer-perceived, debounce included). Average + median + sample
 *   size; null when there is no sample.
 *
 * Period-scoped Pulse review lists/categories keep their own period
 * definition and must be labelled as period activity, never as the live
 * queue. Queue cards always use the LIVE numbers above.
 */

import { query, sql, type QueryInput } from "@/lib/db";
import { OPEN_ESCALATION_SQL } from "@/modules/escalations/open-escalation-sql";
import {
  INBOX_HEALTH_JOINS,
  NEEDS_REPLY_PREDICATE_SQL,
} from "@/modules/messaging/inbox-review-sql";
import { OTP_INBOX_MARKER } from "@/modules/otp/redaction";
import {
  resolveUtcMonthPeriod,
  USAGE_EVENT_AI_REPLY,
  USAGE_EVENT_WHATSAPP_OUTBOUND,
} from "@/modules/billing/period";

export const METRIC_DEFINITIONS = {
  needsReplyConversations:
    "Live distinct conversations needing a human reply now (Inbox review queue + Pulse NEEDS_REPLY signals), no period filter.",
  openEscalations:
    "Live distinct conversations with an unresolved escalation (OPEN/ACKNOWLEDGED), no period filter.",
  usageAiReplies:
    "Billing usage counter (TblUsagePeriodCounter AI_REPLY_GENERATED) for the current UTC calendar month; same number as quota enforcement.",
  usageWhatsappOutbound:
    "Billing usage counter (TblUsagePeriodCounter WHATSAPP_OUTBOUND_MESSAGE) for the current UTC calendar month; includes AI/manual/campaign/OTP/hold sends, not only stored chat messages.",
  periodAiRepliesSent:
    "Stored AI outbound messages sent in the selected period (activity, not billing).",
  periodAiConversations:
    "Distinct conversations with a stored AI outbound message in the selected period.",
  periodWhatsappOutboundSent:
    "Stored outbound WhatsApp messages in the selected period (activity, not billing).",
  responseTime:
    "Seconds from trigger customer message receipt to AI reply job completion for jobs SENT in the selected period (average and median).",
} as const;

/**
 * SQL fragment builders. `businessExpr` and parameter names are internal
 * constants supplied by our own callers, never user input.
 * Needs-reply fragments require @reviewNow and @otpMarker parameters.
 */
export function openEscalationsCountSql(businessExpr: string): string {
  return `(SELECT COUNT(DISTINCT e.ConversationID)
     FROM dbo.TblHumanEscalation e
     WHERE e.BusinessID = ${businessExpr} AND ${OPEN_ESCALATION_SQL}
       AND EXISTS (SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv
         WHERE pv.BusinessID=e.BusinessID AND pv.ConversationID=e.ConversationID))`;
}

export function needsReplyCountSql(businessExpr: string): string {
  return `(SELECT COUNT(1) FROM dbo.TblConversation c
     ${INBOX_HEALTH_JOINS}
     WHERE c.BusinessID = ${businessExpr}
       AND EXISTS (SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv
         WHERE pv.BusinessID=c.BusinessID AND pv.ConversationID=c.ConversationID)
       AND ${NEEDS_REPLY_PREDICATE_SQL})`;
}

export function usageCounterSql(
  businessExpr: string,
  eventType: typeof USAGE_EVENT_AI_REPLY | typeof USAGE_EVENT_WHATSAPP_OUTBOUND,
  periodStartParam: string,
): string {
  return `COALESCE((SELECT Quantity FROM dbo.TblUsagePeriodCounter
     WHERE BusinessID = ${businessExpr}
       AND EventType = N'${eventType}'
       AND PeriodStartUtc = ${periodStartParam}), 0)`;
}

/** Parameters the shared fragments expect, for any surface embedding them. */
export function canonicalMetricParams(now: Date = new Date()): QueryInput[] {
  const usagePeriod = resolveUtcMonthPeriod(now);
  return [
    { name: "reviewNow", type: sql.DateTime2, value: now },
    { name: "otpMarker", type: sql.NVarChar(200), value: OTP_INBOX_MARKER },
    {
      name: "usagePeriodStartUtc",
      type: sql.DateTime2,
      value: usagePeriod.usagePeriodStartUtc,
    },
  ];
}

export type CanonicalBusinessMetrics = {
  needsReplyConversations: number;
  openEscalations: number;
  usage: {
    aiReplies: number;
    whatsappOutbound: number;
    periodStartUtc: Date;
    periodEndUtc: Date;
  };
  periodActivity: {
    aiRepliesSent: number;
    aiConversations: number;
    whatsappOutboundSent: number;
  };
  responseTime: {
    sampleSize: number;
    averageSeconds: number | null;
    medianSeconds: number | null;
  };
};

type CanonicalRow = {
  NeedsReplyConversations: number;
  OpenEscalations: number;
  UsageAiReplies: number;
  UsageWhatsappOutbound: number;
  PeriodAiRepliesSent: number;
  PeriodAiConversations: number;
  PeriodWhatsappOutboundSent: number;
  ResponseSampleSize: number;
  ResponseAverageSeconds: number | null;
  ResponseMedianSeconds: number | null;
};

export function mapCanonicalMetricsRow(
  row: CanonicalRow | undefined,
  usagePeriod: { usagePeriodStartUtc: Date; usagePeriodEndUtc: Date },
): CanonicalBusinessMetrics {
  const sampleSize = Number(row?.ResponseSampleSize ?? 0);
  return {
    needsReplyConversations: Number(row?.NeedsReplyConversations ?? 0),
    openEscalations: Number(row?.OpenEscalations ?? 0),
    usage: {
      aiReplies: Number(row?.UsageAiReplies ?? 0),
      whatsappOutbound: Number(row?.UsageWhatsappOutbound ?? 0),
      periodStartUtc: usagePeriod.usagePeriodStartUtc,
      periodEndUtc: usagePeriod.usagePeriodEndUtc,
    },
    periodActivity: {
      aiRepliesSent: Number(row?.PeriodAiRepliesSent ?? 0),
      aiConversations: Number(row?.PeriodAiConversations ?? 0),
      whatsappOutboundSent: Number(row?.PeriodWhatsappOutboundSent ?? 0),
    },
    responseTime: {
      sampleSize,
      averageSeconds:
        sampleSize > 0 && row?.ResponseAverageSeconds != null
          ? Number(row.ResponseAverageSeconds)
          : null,
      medianSeconds:
        sampleSize > 0 && row?.ResponseMedianSeconds != null
          ? Number(row.ResponseMedianSeconds)
          : null,
    },
  };
}

const PERIOD_MESSAGE_WHERE = `
  m.BusinessID = @businessId AND m.Direction = N'OUTBOUND' AND m.IsHistorical = 0
  AND EXISTS (SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv
    WHERE pv.BusinessID=m.BusinessID AND pv.ConversationID=m.ConversationID)
  AND EXISTS (SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm
    WHERE cm.BusinessID=m.BusinessID AND cm.MessageID=m.MessageID)
  AND COALESCE(m.ProviderTimestampUtc, m.ReceivedAtUtc) >= @periodStart
  AND COALESCE(m.ProviderTimestampUtc, m.ReceivedAtUtc) < @periodEnd`;

/**
 * One query for every canonical number of one business. `periodStart` /
 * `periodEnd` bound only periodActivity + responseTime; the queue and
 * usage numbers are live / current-UTC-month by definition.
 */
export async function getCanonicalBusinessMetrics(params: {
  businessId: string;
  periodStart: Date;
  periodEnd: Date;
  now?: Date;
}): Promise<CanonicalBusinessMetrics> {
  const now = params.now ?? new Date();
  const usagePeriod = resolveUtcMonthPeriod(now);
  const result = await query<CanonicalRow>(
    `SELECT
       ${needsReplyCountSql("@businessId")} AS NeedsReplyConversations,
       ${openEscalationsCountSql("@businessId")} AS OpenEscalations,
       ${usageCounterSql("@businessId", USAGE_EVENT_AI_REPLY, "@usagePeriodStartUtc")} AS UsageAiReplies,
       ${usageCounterSql("@businessId", USAGE_EVENT_WHATSAPP_OUTBOUND, "@usagePeriodStartUtc")} AS UsageWhatsappOutbound,
       (SELECT COUNT(1) FROM dbo.TblMessage m
         WHERE ${PERIOD_MESSAGE_WHERE} AND m.Origin = N'AI') AS PeriodAiRepliesSent,
       (SELECT COUNT(DISTINCT m.ConversationID) FROM dbo.TblMessage m
         WHERE ${PERIOD_MESSAGE_WHERE} AND m.Origin = N'AI') AS PeriodAiConversations,
       (SELECT COUNT(1) FROM dbo.TblMessage m
         WHERE ${PERIOD_MESSAGE_WHERE}) AS PeriodWhatsappOutboundSent,
       rt.SampleSize AS ResponseSampleSize,
       rt.AverageSeconds AS ResponseAverageSeconds,
       rt.MedianSeconds AS ResponseMedianSeconds
     FROM (SELECT 1 AS One) base
     OUTER APPLY (
       SELECT COUNT(1) AS SampleSize, AVG(sec) AS AverageSeconds,
              MAX(medianSec) AS MedianSeconds
       FROM (
         SELECT
           DATEDIFF_BIG(millisecond, triggerMsg.ReceivedAtUtc, job.CompletedAtUtc) / 1000.0 AS sec,
           PERCENTILE_CONT(0.5) WITHIN GROUP (
             ORDER BY DATEDIFF_BIG(millisecond, triggerMsg.ReceivedAtUtc, job.CompletedAtUtc) / 1000.0
           ) OVER () AS medianSec
         FROM dbo.TblAiReplyJob job
         JOIN dbo.TblMessage triggerMsg
           ON triggerMsg.BusinessID = job.BusinessID
          AND triggerMsg.MessageID = job.TriggerMessageID
         WHERE job.BusinessID = @businessId
           AND job.Status = N'SENT'
           AND job.CompletedAtUtc >= @periodStart
           AND job.CompletedAtUtc < @periodEnd
           AND triggerMsg.ReceivedAtUtc IS NOT NULL
           AND job.CompletedAtUtc >= triggerMsg.ReceivedAtUtc
           AND EXISTS (SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv
             WHERE pv.BusinessID=job.BusinessID AND pv.ConversationID=job.ConversationID)
       ) samples
     ) rt`,
    [
      { name: "businessId", type: sql.UniqueIdentifier, value: params.businessId },
      { name: "periodStart", type: sql.DateTime2, value: params.periodStart },
      { name: "periodEnd", type: sql.DateTime2, value: params.periodEnd },
      ...canonicalMetricParams(now),
    ],
  );
  return mapCanonicalMetricsRow(result.recordset[0], usagePeriod);
}
