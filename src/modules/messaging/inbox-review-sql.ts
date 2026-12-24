/**
 * Shared SQL fragments for the live "needs reply" queue.
 *
 * Single source of truth: the Inbox REVIEW filter/list, the Inbox counts,
 * the client dashboard card and the admin per-business metrics all build on
 * these fragments (via src/modules/metrics/canonical-metrics.ts), so the
 * numbers can never drift apart again. Aliases are internal constants
 * (c = TblConversation), never user-provided input. Parameters expected by
 * the predicates: @reviewNow (DateTime2), @otpMarker (NVarChar).
 * No writes.
 */
import { OPEN_ESCALATION_SQL } from "@/modules/escalations/open-escalation-sql";
import {
  AI_REPLY_HEALTH_WINDOW_MS,
  AI_REPLY_STALL_MS,
} from "@/modules/ai/reply-health";

// Shared joins and predicates for the paginated review queue and its global count.
// Match conversationStatus / deriveAiReplyHealth precedence. No writes.
export const INBOX_HEALTH_JOINS = `     LEFT JOIN TblConversationAiState ai
       ON ai.BusinessID = c.BusinessID AND ai.ConversationID = c.ConversationID
     LEFT JOIN TblChannelAiSetting s
       ON s.BusinessID = c.BusinessID
      AND s.ChannelConnectionID = c.ChannelConnectionID
     OUTER APPLY (
       SELECT TOP 1 m.MessageID, m.ContentType, m.ReceivedAtUtc, m.CreatedAtUtc
       FROM TblMessage m
       WHERE m.BusinessID = c.BusinessID
         AND m.ConversationID = c.ConversationID
         AND m.Direction = N'INBOUND' AND m.IsHistorical=0 AND EXISTS (SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm WHERE cm.BusinessID=m.BusinessID AND cm.MessageID=m.MessageID)
       ORDER BY m.CreatedAtUtc DESC
     ) li
     OUTER APPLY (
       SELECT TOP 1 j.Status, j.LastErrorCode, j.NotBeforeUtc
       FROM TblAiReplyJob j
       WHERE j.BusinessID = c.BusinessID
         AND j.ConversationID = c.ConversationID
         AND j.TriggerMessageID = li.MessageID
       ORDER BY j.CreatedAtUtc DESC
     ) lj`;
export const INBOX_ANSWERED_SQL = `li.MessageID IS NOT NULL AND EXISTS (
          SELECT 1
          FROM TblMessage mo
          WHERE mo.BusinessID = c.BusinessID
            AND mo.ConversationID = c.ConversationID
            AND mo.Direction = N'OUTBOUND' AND mo.IsHistorical=0 AND EXISTS (SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm WHERE cm.BusinessID=mo.BusinessID AND cm.MessageID=mo.MessageID)
            AND mo.CreatedAtUtc >= li.CreatedAtUtc
            AND (mo.TextContent IS NULL OR mo.TextContent<>@otpMarker)
        )`;
export const INBOX_OPEN_CASE = `EXISTS (SELECT 1 FROM dbo.TblHumanEscalation e
  WHERE e.BusinessID=c.BusinessID AND e.ConversationID=c.ConversationID AND ${OPEN_ESCALATION_SQL})`;
export const INBOX_PHASE = `(SELECT TOP 1 e.FollowUpPhase FROM dbo.TblHumanEscalation e
  WHERE e.BusinessID=c.BusinessID AND e.ConversationID=c.ConversationID AND ${OPEN_ESCALATION_SQL}
  ORDER BY e.CreatedAtUtc DESC)`;
export const INBOX_REVIEW_SQL = `(
  -- A new human-owned inbound takes precedence over the case phase.
  (ai.Mode=N'HUMAN_PAUSED' AND c.LastInboundAtUtc>COALESCE(ai.LastHumanReplyAtUtc,'19000101')
    AND c.LastInboundAtUtc>COALESCE(ai.PausedAtUtc,'19000101')
    AND c.LastInboundAtUtc>COALESCE((SELECT MAX(e.LastHumanReplyAtUtc) FROM dbo.TblHumanEscalation e
      WHERE e.BusinessID=c.BusinessID AND e.ConversationID=c.ConversationID AND ${OPEN_ESCALATION_SQL}), '19000101')
    AND (c.IsArchived=0 OR ${INBOX_OPEN_CASE}))
  OR (${INBOX_OPEN_CASE} AND COALESCE(${INBOX_PHASE},N'NEEDS_ATTENTION') NOT IN(N'IN_PROGRESS',N'WAITING_CUSTOMER'))
  OR (c.IsArchived=0 AND NOT ${INBOX_OPEN_CASE} AND (
    ai.Mode=N'SAFETY_PAUSED'
    OR ((ai.Mode=N'AUTO' OR ai.Mode IS NULL)
      AND s.AutoReplyEnabled=1 AND s.EnabledAtUtc IS NOT NULL
      AND li.ReceivedAtUtc>=s.EnabledAtUtc
      AND li.ReceivedAtUtc>=DATEADD(millisecond,-${AI_REPLY_HEALTH_WINDOW_MS},@reviewNow)
      AND NOT (${INBOX_ANSWERED_SQL})
      AND (lj.Status IS NULL
        OR (lj.Status IN(N'FAILED',N'SKIPPED') AND UPPER(COALESCE(lj.LastErrorCode,N'')) NOT IN(N'AI_DISABLED',N'AI_DISABLED_BEFORE_SEND'))
        OR (lj.Status IN(N'PENDING',N'PROCESSING')
          AND li.ReceivedAtUtc<DATEADD(millisecond,-${AI_REPLY_STALL_MS},@reviewNow)
          AND (lj.NotBeforeUtc IS NULL OR lj.NotBeforeUtc<DATEADD(millisecond,-${AI_REPLY_STALL_MS},@reviewNow)))))
  ))
)`;

/**
 * Pulse signal still waiting for a reply, on a conversation that no open
 * escalation already owns (the escalation is the actionable case then).
 * Live queue: intentionally NOT period-filtered, so a stuck case from a
 * previous month never disappears from "needs reply".
 */
export const SIGNAL_NEEDS_REPLY_SQL = `(c.IsArchived=0 AND EXISTS (
  SELECT 1 FROM dbo.TblPulseSignal p
  WHERE p.BusinessID=c.BusinessID AND p.ConversationID=c.ConversationID
    AND p.ReviewStatus=N'OPEN' AND p.ActionType IS NOT NULL
    AND p.ActionState=N'NEEDS_REPLY'
    AND EXISTS (SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm
      WHERE cm.BusinessID=p.BusinessID AND cm.MessageID=p.MessageID)
    AND NOT EXISTS (SELECT 1 FROM dbo.TblHumanEscalation e
      WHERE e.BusinessID=p.BusinessID AND e.ConversationID=p.ConversationID
        AND ${OPEN_ESCALATION_SQL})
))`;

/**
 * Canonical "needs reply" conversation predicate (live, distinct
 * conversations): the Inbox review queue (human-owned new inbound, open
 * escalation needing attention, safety pause, failed/stalled AI reply)
 * UNION Pulse signals still needing a reply. Requires INBOX_HEALTH_JOINS.
 */
export const NEEDS_REPLY_PREDICATE_SQL =
  `(${INBOX_REVIEW_SQL} OR ${SIGNAL_NEEDS_REPLY_SQL})`;
