import { withTransaction } from "@/lib/db";
import { getAgent } from "@/modules/agents/service";
import {
  consumeQuotaReservation,
  markQuotaReservationUncertain,
  releaseQuotaReservation,
  reserveQuota,
} from "@/modules/billing/entitlements";
import {
  isPlanEntitlementError,
  PLAN_ERROR_CODES,
} from "@/modules/billing/errors";
import {
  USAGE_EVENT_AI_REPLY,
  USAGE_EVENT_WHATSAPP_OUTBOUND,
  aiReplyReservationKey,
  waOutboundReservationKey,
} from "@/modules/billing/period";
import { getChannelConnection } from "@/modules/channels/repository";
import {
  sendAccountMessage,
  WhatsAppRuntimeError,
} from "@/modules/channels/runtime-client";
import { listItems } from "@/modules/knowledge/service";
import type { AiReplyJob } from "@/types/domain";
import { blocksAiContact } from "@/modules/messaging/private-contact-service";
import * as messagingRepo from "@/modules/messaging/repository";

import {
  evaluateConversationAiSendGate,
} from "./conversation-state-repository";
import { createGeminiProvider, AiProviderError } from "./gemini-provider";
import { evaluateConversationLoopGuard, logAiSafety } from "./guard-repository";
import {
  assertJobLeaseOwned,
  completeJob,
  getJob,
  persistGeneratedReply,
  recordAmbiguousOutbound,
} from "./jobs-repository";
import {
  isAiJobLeaseLostError,
} from "./lease";
import {
  aiOutboundIdempotencyKey,
} from "./outbound-policy";
import { stripMarkdownForWhatsApp } from "./reply-text";
import { guardUnconfirmedClaims } from "./reply-claim-guard";
import {
  MAX_HISTORY_MESSAGES,
  MAX_KNOWLEDGE_CHARS,
  type AiReplyProvider,
} from "./provider";
import {
  selectKnowledgeForReply,
  type KnowledgeSearchDeps,
} from "./knowledge-search-service";
import {
  formatConversationMemoryBlock,
  isConversationMemoryEnabled,
  MAX_MEMORY_BLOCK_CHARS,
  type ConversationMemoryContext,
} from "./conversation-memory";
import {
  checkCallBudget,
  emptyCallMeter,
  enforceContextBudget,
} from "./context-budget";
import {
  getDefaultConversationMemoryPort,
  type ConversationMemoryPort,
} from "./conversation-memory-service";
import { getChannelAiSettingByConnection } from "./settings-repository";
import { isCustomerFactMemoryEnabled } from "./customer-facts";
import { latestCustomerQuery } from "./knowledge-retrieval";
import {
  getDefaultKnowledgeGapPort,
  type KnowledgeGapPort,
} from "./knowledge-gap-service";
import {
  getDefaultCustomerFactPort,
  type CustomerFactPort,
} from "./customer-fact-service";
import {
  resolveLiveErpContext,
  type LiveErpContextResult,
} from "@/modules/integrations/ai-live-context";
import { resolveInstinctExecutionMode } from "./instinct/config";
import {
  runInstinctShadowIfEligible,
  runInstinctTurn,
} from "./instinct/brain";

export type AiJobLeaseContext = {
  token: string;
  isLost: () => boolean;
  markLost?: () => void;
};

function logAi(
  event: string,
  fields: Record<string, unknown>,
  logger: { info: (...a: unknown[]) => void; warn: (...a: unknown[]) => void },
) {
  const fn = event.includes("fail") || event.includes("skipped")
    || event.includes("unknown") || event.includes("lease")
    ? logger.warn.bind(logger)
    : logger.info.bind(logger);
  fn(`[ai-worker] ${event}`, fields);
}

const KNOWLEDGE_CATEGORY_ORDER = [
  "ABOUT",
  "FAQ",
  "SERVICE",
  "POLICY",
  "LOCATION_INFO",
  "CUSTOM",
] as const;

function orderKnowledge<T extends { category: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const ia = KNOWLEDGE_CATEGORY_ORDER.indexOf(
      a.category as (typeof KNOWLEDGE_CATEGORY_ORDER)[number],
    );
    const ib = KNOWLEDGE_CATEGORY_ORDER.indexOf(
      b.category as (typeof KNOWLEDGE_CATEGORY_ORDER)[number],
    );
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
}

async function handleAmbiguousOutbound(params: {
  job: AiReplyJob;
  leaseToken: string | null;
  logger: { info: (...a: unknown[]) => void; warn: (...a: unknown[]) => void };
}): Promise<{ status: "FAILED" | "DEFERRED" | "LEASE_LOST"; errorCode: string }> {
  const { job, logger, leaseToken } = params;
  const businessId = job.businessId;

  if (!leaseToken) {
    return { status: "LEASE_LOST", errorCode: "LEASE_LOST" };
  }

  try {
    const result = await recordAmbiguousOutbound({
      businessId,
      jobId: job.aiReplyJobId,
      conversationId: job.conversationId,
      leaseToken,
    });

    if (result.outcome === "finalized") {
      logAi("outbound_unknown_final", {
        businessId,
        conversationId: job.conversationId,
        jobId: job.aiReplyJobId,
        outboundUnknownCount: result.outboundUnknownCount,
        reason: "OUTBOUND_RESULT_UNKNOWN_FINAL",
      }, logger);
      logAiSafety(
        "safety_paused",
        {
          businessId,
          conversationId: job.conversationId,
          jobId: job.aiReplyJobId,
          reason: "AMBIGUOUS_OUTBOUND",
        },
        logger,
      );
      return { status: "FAILED", errorCode: "OUTBOUND_RESULT_UNKNOWN_FINAL" };
    }

    logAi("outbound_unknown_retry", {
      businessId,
      conversationId: job.conversationId,
      jobId: job.aiReplyJobId,
      outboundUnknownCount: result.outboundUnknownCount,
      delaySeconds: result.delaySeconds,
      reason: "OUTBOUND_RESULT_UNKNOWN",
    }, logger);
    return { status: "DEFERRED", errorCode: "OUTBOUND_RESULT_UNKNOWN" };
  } catch (error) {
    if (isAiJobLeaseLostError(error)) {
      logAi("lease_lost", {
        businessId,
        jobId: job.aiReplyJobId,
        phase: "ambiguous_outbound",
      }, logger);
      return { status: "LEASE_LOST", errorCode: "LEASE_LOST" };
    }
    throw error;
  }
}

export async function processAiReplyJob(params: {
  job: AiReplyJob;
  provider?: AiReplyProvider;
  sendMessage?: typeof sendAccountMessage;
  lease?: AiJobLeaseContext | null;
  logger?: { info: (...a: unknown[]) => void; warn: (...a: unknown[]) => void };
  /** Rolling conversation memory; null disables, undefined uses the default. */
  conversationMemory?: ConversationMemoryPort | null;
  /** Hybrid knowledge search deps (tests); undefined uses production defaults. */
  knowledgeSearch?: KnowledgeSearchDeps;
  /** Per-customer fact memory (M4); null disables, undefined uses the default. */
  customerFacts?: CustomerFactPort | null;
  /** Knowledge-gap recording (M5); null disables, undefined uses the default. */
  knowledgeGaps?: KnowledgeGapPort | null;
}): Promise<{
  status: "SENT" | "SKIPPED" | "FAILED" | "DEFERRED" | "LEASE_LOST";
  errorCode?: string;
}> {
  const logger = params.logger ?? console;
  const job = params.job;
  const businessId = job.businessId;
  const sendMessage = params.sendMessage ?? sendAccountMessage;
  const idempotencyKey = aiOutboundIdempotencyKey(job.aiReplyJobId);
  const leaseToken = params.lease?.token ?? job.leaseToken ?? null;

  const markLeaseLostLocally = () => {
    params.lease?.markLost?.();
  };

  async function requireLiveLease(phase: string): Promise<boolean> {
    if (params.lease?.isLost()) {
      markLeaseLostLocally();
      logAi("lease_lost", { businessId, jobId: job.aiReplyJobId, phase }, logger);
      return false;
    }
    if (!leaseToken) {
      markLeaseLostLocally();
      logAi("lease_lost", {
        businessId,
        jobId: job.aiReplyJobId,
        phase,
        reason: "missing_token",
      }, logger);
      return false;
    }
    try {
      await assertJobLeaseOwned({
        businessId,
        jobId: job.aiReplyJobId,
        leaseToken,
      });
      return true;
    } catch (error) {
      if (isAiJobLeaseLostError(error)) {
        markLeaseLostLocally();
        logAi("lease_lost", { businessId, jobId: job.aiReplyJobId, phase }, logger);
        return false;
      }
      throw error;
    }
  }

  async function completeFenced(
    args: Omit<Parameters<typeof completeJob>[0], "businessId" | "jobId" | "leaseToken">,
  ): Promise<"ok" | "lease_lost"> {
    if (!leaseToken) {
      markLeaseLostLocally();
      logAi("lease_lost", {
        businessId,
        jobId: job.aiReplyJobId,
        phase: "complete_missing_token",
      }, logger);
      return "lease_lost";
    }
    try {
      await completeJob({
        ...args,
        businessId,
        jobId: job.aiReplyJobId,
        leaseToken,
      });
      return "ok";
    } catch (error) {
      if (isAiJobLeaseLostError(error)) {
        markLeaseLostLocally();
        logAi("lease_lost", {
          businessId,
          jobId: job.aiReplyJobId,
          phase: "complete",
        }, logger);
        return "lease_lost";
      }
      throw error;
    }
  }

  const knowledgeGapPort =
    params.knowledgeGaps === undefined
      ? getDefaultKnowledgeGapPort()
      : params.knowledgeGaps;
  // Latest customer question, captured during generation so a terminal
  // failure escalation can also record a knowledge-gap event (M5).
  let gapQueryForEscalation = "";

  async function finishTerminal(
    status: "SKIPPED" | "FAILED",
    errorCode: string,
    logFields: Record<string, unknown> = {},
  ): Promise<{ status: "SKIPPED" | "FAILED" | "LEASE_LOST"; errorCode: string }> {
    const done = await completeFenced({ status, errorCode });
    if (done === "lease_lost") {
      return { status: "LEASE_LOST", errorCode: "LEASE_LOST" };
    }
    const event = status === "SKIPPED" ? "skipped" : "failed";
    logAi(event, {
      businessId,
      jobId: job.aiReplyJobId,
      errorCode,
      ...logFields,
    }, logger);
    // Escalate definitive customer-impacting failures, not stale/paused jobs.
    // Failure to enqueue an owner alert must never change AI job accounting.
    const humanReasons = new Set([
      "GEMINI_FAILED", "GEMINI_EMPTY", "AGENT_NOT_AVAILABLE",
      "DESTINATION_UNAVAILABLE", "LOOP_GUARD_ACTIVE",
      "NOT_READY", "LOGGED_OUT", "NOT_STARTED", "SEND_FAILED",
      "ACCOUNT_KEY_MISSING", "OUTBOUND_RESULT_UNKNOWN_FINAL",
    ]);
    const importantFailure = humanReasons.has(errorCode)
      || errorCode.startsWith("GEMINI_")
      || errorCode.includes("QUOTA_EXCEEDED")
      || errorCode.startsWith("PLAN_");
    if (importantFailure) {
      // M5: an escalation is also a knowledge-gap signal. Fail-open:
      // recording must never change AI job accounting.
      if (knowledgeGapPort && gapQueryForEscalation) {
        try {
          await knowledgeGapPort.recordEscalationGap({
            businessId,
            conversationId: job.conversationId,
            query: gapQueryForEscalation,
            reason: errorCode,
          });
        } catch {
          logAi("knowledge_gap_record_failed", {
            businessId,
            conversationId: job.conversationId,
            jobId: job.aiReplyJobId,
            phase: "escalation",
          }, logger);
        }
      }
      try {
        const { createEscalation } = await import("@/modules/escalations/service");
        await createEscalation({
          businessId,
          conversationId: job.conversationId,
          reasonCode: "AI_REPLY_FAILED",
          reason: "الموظف الذكي لم يتمكن من إرسال رد للعميل: " + errorCode,
          pauseAi: true,
        });
      } catch (alertError) {
        logger.warn("[ai-worker] escalation_enqueue_failed", {
          jobId: job.aiReplyJobId,
          code: alertError instanceof Error ? alertError.name : "UNKNOWN",
        });
      }
    }
    return { status, errorCode };
  }

  const memoryPort = isConversationMemoryEnabled()
    ? params.conversationMemory ?? getDefaultConversationMemoryPort()
    : null;
  const customerFactPort = isCustomerFactMemoryEnabled()
    ? params.customerFacts ?? getDefaultCustomerFactPort()
    : null;
  const aiKey = aiReplyReservationKey(job.aiReplyJobId);
  const waKey = waOutboundReservationKey(job.aiReplyJobId);
  // releaseEligible: this attempt freshly reserved (RESERVED && !idempotent).
  // held: any live commitment (RESERVED or UNCERTAIN) — needed to mark UNCERTAIN
  // after ambiguity even when reclaiming a prior RESERVED from a crash window.
  let aiReleaseEligible = false;
  let waReleaseEligible = false;
  let aiHeld = false;
  let waHeld = false;

  async function releaseAiQuota(): Promise<void> {
    if (!aiReleaseEligible) return;
    await releaseQuotaReservation({
      businessId,
      eventType: USAGE_EVENT_AI_REPLY,
      reservationKey: aiKey,
    });
    aiReleaseEligible = false;
    aiHeld = false;
  }

  async function releaseWaQuota(): Promise<void> {
    if (!waReleaseEligible) return;
    await releaseQuotaReservation({
      businessId,
      eventType: USAGE_EVENT_WHATSAPP_OUTBOUND,
      reservationKey: waKey,
    });
    waReleaseEligible = false;
    waHeld = false;
  }

  async function releaseReservedQuotas(): Promise<void> {
    await releaseWaQuota();
    await releaseAiQuota();
  }

  async function keepQuotasUncertain(): Promise<void> {
    if (aiHeld) {
      await markQuotaReservationUncertain({
        businessId,
        eventType: USAGE_EVENT_AI_REPLY,
        reservationKey: aiKey,
      });
      aiReleaseEligible = false;
    }
    if (waHeld) {
      await markQuotaReservationUncertain({
        businessId,
        eventType: USAGE_EVENT_WHATSAPP_OUTBOUND,
        reservationKey: waKey,
      });
      waReleaseEligible = false;
    }
  }

  logAi("job_claimed", {
    businessId,
    conversationId: job.conversationId,
    jobId: job.aiReplyJobId,
  }, logger);

  const waitMs = job.notBeforeUtc.getTime() - Date.now();
  if (waitMs > 0 && waitMs < 5_000) {
    logAi("debounce_wait", {
      businessId,
      conversationId: job.conversationId,
      jobId: job.aiReplyJobId,
      latencyMs: waitMs,
    }, logger);
    await new Promise((r) => setTimeout(r, waitMs));
  }

  const setting = await getChannelAiSettingByConnection({
    businessId,
    channelConnectionId: job.channelConnectionId,
  });
  if (!setting?.autoReplyEnabled) {
    return finishTerminal("SKIPPED", "AI_DISABLED");
  }

  let agent;
  try {
    agent = await getAgent({ businessId, agentId: setting.agentId });
  } catch {
    return finishTerminal("SKIPPED", "AGENT_NOT_AVAILABLE");
  }
  if (!agent.isActive) {
    return finishTerminal("SKIPPED", "AGENT_NOT_AVAILABLE");
  }

  const contact = await messagingRepo.getContactForBusiness({
    businessId,
    contactId: job.contactId,
  });
  const customerPhoneHint = contact?.phoneNormalized ?? null;
  if (await blocksAiContact(businessId, customerPhoneHint, job.createdAtUtc)) return finishTerminal("SKIPPED", "PRIVATE_CONTACT");
  const destination =
    customerPhoneHint
    || (contact?.externalContactKey?.endsWith("@lid")
      ? contact.externalContactKey
      : null);
  if (!destination) {
    return finishTerminal("SKIPPED", "DESTINATION_UNAVAILABLE");
  }

  const connection = await getChannelConnection({
    businessId,
    channelConnectionId: job.channelConnectionId,
  });
  const accountKey = connection?.externalAccountKey;
  if (!accountKey) {
    return finishTerminal("FAILED", "ACCOUNT_KEY_MISSING");
  }

  // Authoritative AI quota gate (idempotent on retries / reclaim).
  try {
    const aiReserve = await reserveQuota({
      businessId,
      eventType: USAGE_EVENT_AI_REPLY,
      reservationKey: aiKey,
    });
    aiHeld =
      aiReserve.state === "RESERVED" || aiReserve.state === "UNCERTAIN";
    // Fresh RESERVED only — reused RESERVED (idempotent) must not auto-release.
    aiReleaseEligible =
      aiReserve.state === "RESERVED" && aiReserve.idempotent === false;
  } catch (error) {
    if (isPlanEntitlementError(error)) {
      return finishTerminal("SKIPPED", error.code);
    }
    throw error;
  }

  // Reuse durable generated reply on outbound recovery — never call Gemini again.
  let replyText = job.generatedReplyText?.trim() || "";
  let modelName = job.generatedModel || "unknown";
  let genLatency = 0;

  if (!replyText) {
    if (!(await requireLiveLease("before_generation"))) {
      return { status: "LEASE_LOST", errorCode: "LEASE_LOST" };
    }

    const recentMessages = await messagingRepo.listRecentTextMessages({
      businessId,
      conversationId: job.conversationId,
      limit: MAX_HISTORY_MESSAGES,
    });

    // Rolling memory of messages older than the verbatim window above.
    // Fail-open: a missing table (pre-migration), DB error, or disabled flag
    // must never block the reply — it only means no summary this turn.
    let conversationMemory: ConversationMemoryContext | null = null;
    if (memoryPort) {
      try {
        conversationMemory = await memoryPort.loadForReply({
          businessId,
          conversationId: job.conversationId,
          recentMessages: recentMessages.map((m) => ({
            direction: m.direction,
            textContent: m.textContent,
          })),
        });
      } catch {
        logAi("memory_load_failed", {
          businessId,
          conversationId: job.conversationId,
          jobId: job.aiReplyJobId,
        }, logger);
      }
    }

    // Per-customer fact memory (M4): budgeted, ranked block. Fail-open
    // like conversation memory — a missing table (pre-migration 120) or
    // DB error only means no customer facts this turn.
    let customerFactsBlock: string | null = null;
    if (customerFactPort) {
      try {
        customerFactsBlock = await customerFactPort.loadBlockForReply({
          businessId,
          contactId: job.contactId,
        });
      } catch {
        logAi("customer_facts_load_failed", {
          businessId,
          conversationId: job.conversationId,
          jobId: job.aiReplyJobId,
        }, logger);
      }
    }

    const knowledgeItems = orderKnowledge(
      await listItems({ businessId, includeInactive: false }),
    );
    // Hybrid keyword+embedding search when embeddings are available;
    // fail-open to lexical selection on any gap (missing migration 119,
    // no provider key, DB/provider error). Abstention returns no knowledge
    // rather than a whole-KB dump. Mode is logged for observability.
    const knowledgeSelection = await selectKnowledgeForReply({
      businessId,
      items: knowledgeItems,
      recentMessages,
      maxChars: MAX_KNOWLEDGE_CHARS,
      deps: params.knowledgeSearch,
    });
    const relevantKnowledge = knowledgeSelection.items;
    logAi("knowledge_selection", {
      businessId,
      conversationId: job.conversationId,
      jobId: job.aiReplyJobId,
      mode: knowledgeSelection.mode,
      reason: knowledgeSelection.reason ?? null,
      selected: relevantKnowledge.length,
      bestKeywordScore: knowledgeSelection.bestKeywordScore ?? null,
      bestVectorSimilarity: knowledgeSelection.bestVectorSimilarity ?? null,
    }, logger);
    let knowledge = relevantKnowledge.map((item) => ({
      category: item.category,
      title: item.title,
      content: item.content,
      topicKey: item.topicKey,
      topicTitle: item.topicTitle,
    }));

    const beforeWrite = async (): Promise<boolean> => {
      if (!(await requireLiveLease("before_erp_write"))) return false;
      if (await blocksAiContact(businessId, customerPhoneHint, job.createdAtUtc)) return false;
      const active = await getChannelAiSettingByConnection({
        businessId,
        channelConnectionId: job.channelConnectionId,
      });
      if (!active?.autoReplyEnabled || !active.enabledAtUtc ||
          job.createdAtUtc.getTime() < active.enabledAtUtc.getTime()) return false;
      const gate = await evaluateConversationAiSendGate({
        businessId,
        conversationId: job.conversationId,
        jobCreatedAtUtc: job.createdAtUtc,
      });
      return gate.allow;
    };

    const agentProfile = {
      name: agent.name,
      roleTitle: agent.roleTitle,
      language: agent.language,
      dialect: agent.dialect,
      tone: agent.tone,
      instructions: agent.instructions,
    };

    // ERP enrichment is optional: its failure must never block the reply.
    const liveErpContext: LiveErpContextResult = await resolveLiveErpContext({
      businessId,
      recentMessages,
      customerPhoneHint,
      beforeWrite,
    }).catch(() => ({
      text:
        "LIVE ERP STATUS: Live ERP lookup was unavailable. "
        + "Do not guess current operational data; offer human confirmation.",
      tool: null,
      status: "UNAVAILABLE" as const,
    }));

    if (await blocksAiContact(businessId, customerPhoneHint, job.createdAtUtc)) {
      await releaseAiQuota();
      return finishTerminal("SKIPPED", "PRIVATE_CONTACT");
    }

    // M5 knowledge-gap recording: miss/abstention/low-score/rephrase
    // signals from this selection, stored as normalized+redacted question
    // only. Fail-open (missing migration 121 / DB error never blocks the
    // reply) and after the private-contact recheck, so private contacts
    // never produce gap rows.
    gapQueryForEscalation = latestCustomerQuery(recentMessages);
    if (knowledgeGapPort) {
      try {
        const recorded = await knowledgeGapPort.recordSelectionGap({
          businessId,
          conversationId: job.conversationId,
          query: gapQueryForEscalation,
          mode: knowledgeSelection.mode,
          reason: knowledgeSelection.reason,
          selectedCount: relevantKnowledge.length,
          bestKeywordScore: knowledgeSelection.bestKeywordScore,
          bestVectorSimilarity: knowledgeSelection.bestVectorSimilarity,
          recentMessages,
        });
        if (recorded.length > 0) {
          logAi("knowledge_gap_recorded", {
            businessId,
            conversationId: job.conversationId,
            jobId: job.aiReplyJobId,
            eventTypes: recorded,
          }, logger);
        }
      } catch {
        logAi("knowledge_gap_record_failed", {
          businessId,
          conversationId: job.conversationId,
          jobId: job.aiReplyJobId,
          phase: "selection",
        }, logger);
      }
    }
    // Context budget harness: measure every injected section and enforce
    // hard ceilings with the fixed degradation ladder (facts → summary →
    // knowledge). History gets absolute caps so a giant message cannot
    // bypass the ceiling. Pure trimming only — never rewrites content.
    const budgetStartedAt = Date.now();
    const budgeted = enforceContextBudget({
      knowledgeItems: knowledge.map(
        (item) =>
          `${item.topicTitle?.trim() ? `TOPIC: ${item.topicTitle}\n` : ""}[${item.category}] ${item.title}\n${item.content}`,
      ),
      customerFacts: customerFactsBlock,
      memory: conversationMemory
        ? formatConversationMemoryBlock(
            conversationMemory,
            MAX_MEMORY_BLOCK_CHARS,
          )
        : null,
      liveContext: liveErpContext.text,
      history: recentMessages.map((m) => m.textContent ?? ""),
    });
    knowledge = budgeted.knowledgeKeptIndexes.map((index, position) => {
      const item = knowledge[index]!;
      const keptText = budgeted.knowledgeItems[position]!;
      // A lone truncated survivor carries its cut in the rendered text;
      // reflect it in content so the provider cannot re-expand it.
      return keptText.length < item.content.length
        ? { ...item, content: keptText }
        : item;
    });
    customerFactsBlock = budgeted.sections.customerFacts;
    const conversationMemoryBlock = budgeted.sections.memory;
    const budgetedLiveContext = budgeted.sections.liveContext;
    const budgetedHistory = recentMessages
      .slice(recentMessages.length - budgeted.sections.history.length)
      .map((message, index) => ({
        ...message,
        textContent: budgeted.sections.history[index] ?? message.textContent,
      }));
    const formattedBudgetedHistory = budgetedHistory.map((m) => ({
      direction: m.direction,
      textContent: m.textContent,
      createdAtUtc: m.createdAtUtc,
      messageId: m.messageId,
    }));
    const callMeter = {
      ...emptyCallMeter(),
      modelCalls: liveErpContext.replyText ? 0 : 1,
      embeddingCalls: knowledgeSelection.meter.embeddingCalls,
      embeddingTexts: knowledgeSelection.meter.embeddingTexts,
      rerankerCalls: knowledgeSelection.meter.rerankerCalls,
    };
    const callVerdict = checkCallBudget(callMeter);
    logAi("context_budget", {
      businessId,
      conversationId: job.conversationId,
      jobId: job.aiReplyJobId,
      injectedCharsBefore: budgeted.before.total.chars,
      injectedChars: budgeted.after.total.chars,
      injectedApproxTokens: budgeted.after.total.approxTokens,
      knowledgeChars: budgeted.after.knowledge.chars,
      customerFactsChars: budgeted.after.customerFacts.chars,
      memoryChars: budgeted.after.memory.chars,
      historyChars: budgeted.after.history.chars,
      liveContextChars: budgeted.after.liveContext.chars,
      degradationSteps: budgeted.steps,
      stillOverBudget: budgeted.stillOverBudget,
      modelCalls: callMeter.modelCalls,
      embeddingCalls: callMeter.embeddingCalls,
      embeddingTexts: callMeter.embeddingTexts,
      rerankerCalls: callMeter.rerankerCalls,
      callBudgetViolations: callVerdict.violations,
      budgetEnforceMs: Date.now() - budgetStartedAt,
    }, logger);

    const instinctMode = resolveInstinctExecutionMode({
      businessId,
      callerPhone: customerPhoneHint,
    });

    if (instinctMode === "live" && !liveErpContext.replyText) {
      try {
        const instinctResult = await runInstinctTurn({
          businessId,
          conversationId: job.conversationId,
          verifiedCallerPhone: customerPhoneHint,
          verifiedCallerName: contact?.displayName ?? null,
          agent: agentProfile,
          knowledge,
          recentMessages: formattedBudgetedHistory,
          executionMode: "live",
          beforeWrite,
        });
        if (instinctResult.replyText.trim()) {
          replyText = instinctResult.replyText;
          modelName = "instinct-v1";
          genLatency = instinctResult.totalLatencyMs;
          logAi("instinct_live_complete", {
            businessId,
            conversationId: job.conversationId,
            jobId: job.aiReplyJobId,
            envelopeId: instinctResult.envelopeId,
            stepsUsed: instinctResult.stepsUsed,
            toolAudit: instinctResult.toolAudit,
            latencyMs: instinctResult.totalLatencyMs,
          }, logger);
        }
      } catch (instinctError) {
        logAi("instinct_live_fallback", {
          businessId,
          conversationId: job.conversationId,
          jobId: job.aiReplyJobId,
          error: instinctError instanceof Error ? instinctError.message : "unknown",
        }, logger);
      }
    }

    const provider = params.provider ?? createGeminiProvider();

    logAi("generation_start", {
      businessId,
      conversationId: job.conversationId,
      jobId: job.aiReplyJobId,
      knowledgeTotal: knowledgeItems.length,
      knowledgeSelected: knowledge.length,
      topicCount: new Set(
        relevantKnowledge.map((item) => item.topicKey).filter(Boolean),
      ).size,
      liveErpStatus: liveErpContext.status,
      liveErpTool: liveErpContext.tool,
    }, logger);

    try {
      if (!replyText) {
        // A write result must never be paraphrased by generative AI: the
        // customer must only hear exactly what the ERP confirmed.
        if (liveErpContext.replyText) {
          replyText = liveErpContext.replyText;
          modelName = "erp-verified-action";
          genLatency = 0;
        } else {
          const generated = await provider.generateReply({
            businessId,
            conversationId: job.conversationId,
            agent: agentProfile,
            knowledge,
            recentMessages: formattedBudgetedHistory,
            customerPhoneHint,
            liveContext: budgetedLiveContext,
            conversationMemory,
            conversationMemoryBlock,
            customerFactsBlock,
          });
          replyText = generated.text;
          modelName = generated.model;
          genLatency = generated.latencyMs;
        }
      }
      if (!replyText.trim()) {
        await releaseAiQuota();
        return finishTerminal("FAILED", "GEMINI_EMPTY");
      }
      // Outbound safety normalization before persist, so the stored reply,
      // any crash-retry reuse, and the sent message are identical: strip
      // Markdown, and block booking/discount confirmations that no
      // successful ERP write verified. Only the ERP-verified write reply
      // (which bypasses generation) may confirm a booking change.
      const guarded = guardUnconfirmedClaims(
        stripMarkdownForWhatsApp(replyText),
        { booking: modelName === "erp-verified-action" || modelName === "instinct-v1" },
      );
      if (guarded.blocked.length > 0) {
        logAi("unconfirmed_claim_blocked", {
          businessId,
          conversationId: job.conversationId,
          jobId: job.aiReplyJobId,
          blocked: guarded.blocked,
        }, logger);
      }
      replyText = guarded.text;
      if (!replyText.trim()) {
        await releaseAiQuota();
        return finishTerminal("FAILED", "GEMINI_EMPTY");
      }
    } catch (error) {
      await releaseAiQuota();
      const code =
        error instanceof AiProviderError ? error.code : "GEMINI_FAILED";
      return finishTerminal("FAILED", code);
    }

    if (instinctMode === "shadow") {
      // Fire-and-forget shadow evaluation on allowlisted phone(s) only:
      // never delays live delivery and never executes ERP writes.
      void runInstinctShadowIfEligible({
        businessId,
        conversationId: job.conversationId,
        jobId: job.aiReplyJobId,
        verifiedCallerPhone: customerPhoneHint,
        verifiedCallerName: contact?.displayName ?? null,
        agent: agentProfile,
        knowledge,
        recentMessages: formattedBudgetedHistory,
        liveReplyText: replyText,
        liveModel: modelName,
        logger,
      });
    }

    if (!(await requireLiveLease("before_persist_generated"))) {
      return { status: "LEASE_LOST", errorCode: "LEASE_LOST" };
    }

    try {
      await persistGeneratedReply({
        businessId,
        jobId: job.aiReplyJobId,
        replyText,
        model: modelName,
        leaseToken,
      });
    } catch (error) {
      if (isAiJobLeaseLostError(error)) {
        markLeaseLostLocally();
        return { status: "LEASE_LOST", errorCode: "LEASE_LOST" };
      }
      throw error;
    }

    logAi("generation_complete", {
      businessId,
      conversationId: job.conversationId,
      jobId: job.aiReplyJobId,
      latencyMs: genLatency,
      model: modelName,
    }, logger);
  } else {
    // Reused replies were normalized before persist; re-applying is
    // deterministic and also covers rows persisted before this guard.
    const guarded = guardUnconfirmedClaims(
      stripMarkdownForWhatsApp(replyText),
      { booking: modelName === "erp-verified-action" },
    );
    if (guarded.blocked.length > 0) {
      logAi("unconfirmed_claim_blocked", {
        businessId,
        conversationId: job.conversationId,
        jobId: job.aiReplyJobId,
        blocked: guarded.blocked,
        reused: true,
      }, logger);
    }
    replyText = guarded.text;
    logAi("generation_reused", {
      businessId,
      conversationId: job.conversationId,
      jobId: job.aiReplyJobId,
      attempt: job.attemptCount,
    }, logger);
  }

  // Send-time checks (order is deterministic; no check weakens another):
  // 1. global AutoReplyEnabled
  // 2. global activation watermark
  // 3. per-conversation state
  // 4. conversation resume watermark
  // 5. loop guard
  // 6. runtime send
  const liveSetting = await getChannelAiSettingByConnection({
    businessId,
    channelConnectionId: job.channelConnectionId,
  });
  if (!liveSetting?.autoReplyEnabled || !liveSetting.enabledAtUtc) {
    logAiSafety(
      "disabled_before_send",
      {
        businessId,
        conversationId: job.conversationId,
        jobId: job.aiReplyJobId,
        reason: "AI_DISABLED_BEFORE_SEND",
      },
      logger,
    );
    await releaseAiQuota();
    return finishTerminal("SKIPPED", "AI_DISABLED_BEFORE_SEND");
  }

  if (job.createdAtUtc.getTime() < liveSetting.enabledAtUtc.getTime()) {
    logAiSafety(
      "stale_activation",
      {
        businessId,
        conversationId: job.conversationId,
        jobId: job.aiReplyJobId,
        reason: "STALE_ACTIVATION",
      },
      logger,
    );
    await releaseAiQuota();
    return finishTerminal("SKIPPED", "STALE_ACTIVATION");
  }

  const conversationSendGate = await evaluateConversationAiSendGate({
    businessId,
    conversationId: job.conversationId,
    jobCreatedAtUtc: job.createdAtUtc,
  });
  if (!conversationSendGate.allow) {
    const errorCode = conversationSendGate.reason ?? "CONVERSATION_PAUSED";
    if (errorCode === "HUMAN_TAKEOVER_BEFORE_SEND") {
      logAiSafety(
        "human_takeover_before_send",
        {
          businessId,
          conversationId: job.conversationId,
          jobId: job.aiReplyJobId,
          reason: errorCode,
        },
        logger,
      );
    } else if (errorCode === "STALE_CONVERSATION_ACTIVATION") {
      logAiSafety(
        "stale_conversation_activation",
        {
          businessId,
          conversationId: job.conversationId,
          jobId: job.aiReplyJobId,
          reason: errorCode,
        },
        logger,
      );
    } else if (errorCode === "CONVERSATION_SAFETY_PAUSED") {
      logAiSafety(
        "safety_paused",
        {
          businessId,
          conversationId: job.conversationId,
          jobId: job.aiReplyJobId,
          reason: errorCode,
        },
        logger,
      );
    }
    await releaseAiQuota();
    return finishTerminal("SKIPPED", errorCode);
  }

  const sendGuard = await evaluateConversationLoopGuard({
    businessId,
    conversationId: job.conversationId,
    jobId: job.aiReplyJobId,
    logger,
  });
  if (!sendGuard.allow) {
    await releaseAiQuota();
    return finishTerminal("SKIPPED", "LOOP_GUARD_ACTIVE");
  }

  logAi("send_start", {
    businessId,
    conversationId: job.conversationId,
    jobId: job.aiReplyJobId,
    attempt: job.attemptCount,
  }, logger);

  // Final pre-send gate: DB-authoritative ownership (local isLost is only a fast path).
  if (!(await requireLiveLease("before_send"))) {
    return { status: "LEASE_LOST", errorCode: "LEASE_LOST" };
  }

  try {
    const waReserve = await reserveQuota({
      businessId,
      eventType: USAGE_EVENT_WHATSAPP_OUTBOUND,
      reservationKey: waKey,
    });
    waHeld =
      waReserve.state === "RESERVED" || waReserve.state === "UNCERTAIN";
    waReleaseEligible =
      waReserve.state === "RESERVED" && waReserve.idempotent === false;
  } catch (error) {
    if (isPlanEntitlementError(error)) {
      await releaseAiQuota();
      return finishTerminal(
        "SKIPPED",
        error.code === PLAN_ERROR_CODES.WHATSAPP_OUTBOUND_QUOTA_EXCEEDED
          ? PLAN_ERROR_CODES.WHATSAPP_OUTBOUND_QUOTA_EXCEEDED
          : error.code,
      );
    }
    throw error;
  }

  if (await blocksAiContact(businessId, customerPhoneHint, job.createdAtUtc)) {
    await releaseReservedQuotas();
    return finishTerminal("SKIPPED", "PRIVATE_CONTACT");
  }
  let sendResult;
  try {
    sendResult = await sendMessage({
      accountKey,
      phone: destination,
      message: replyText,
      idempotencyKey,
    });
  } catch (error) {
    if (error instanceof WhatsAppRuntimeError) {
      if (error.code === "IDEMPOTENCY_CONFLICT") {
        // Possible prior send — keep commitments.
        await keepQuotasUncertain();
        return finishTerminal("FAILED", "IDEMPOTENCY_CONFLICT");
      }

      const ambiguous =
        error.code === "OUTBOUND_RESULT_UNKNOWN"
        || error.code === "RUNTIME_TIMEOUT"
        || error.code === "RUNTIME_UNAVAILABLE";

      if (ambiguous) {
        await keepQuotasUncertain();
        const deferred = await handleAmbiguousOutbound({
          job,
          leaseToken,
          logger,
        });
        return {
          status: deferred.status,
          errorCode: deferred.errorCode,
        };
      }

      const definitive =
        error.code === "NOT_READY"
        || error.code === "LOGGED_OUT"
        || error.code === "NOT_STARTED"
        || error.status === 409;

      if (definitive) {
        await releaseReservedQuotas();
        const code = error.code;
        return finishTerminal("FAILED", code);
      }

      await keepQuotasUncertain();
      const deferredOther = await handleAmbiguousOutbound({
        job,
        leaseToken,
        logger,
      });
      return {
        status: deferredOther.status,
        errorCode: deferredOther.errorCode,
      };
    }
    await keepQuotasUncertain();
    const deferred = await handleAmbiguousOutbound({
      job,
      leaseToken,
      logger,
    });
    return {
      status: deferred.status,
      errorCode: deferred.errorCode,
    };
  }

  const statusLower = (sendResult.status ?? "").toLowerCase();
  const isDuplicate = statusLower === "duplicate";
  const isSent = statusLower === "sent" || sendResult.success;

  if (sendResult.code === "OUTBOUND_RESULT_UNKNOWN") {
    await keepQuotasUncertain();
    const deferred = await handleAmbiguousOutbound({
      job,
      leaseToken,
      logger,
    });
    return {
      status: deferred.status,
      errorCode: deferred.errorCode,
    };
  }

  if (sendResult.code === "IDEMPOTENCY_CONFLICT") {
    await keepQuotasUncertain();
    return finishTerminal("FAILED", "IDEMPOTENCY_CONFLICT");
  }

  if ((!isSent && !isDuplicate) || !sendResult.messageId) {
    await releaseReservedQuotas();
    const code = sendResult.code || "SEND_FAILED";
    return finishTerminal("FAILED", code);
  }

  const providerMessageId = String(
    sendResult.originalMessageId ?? sendResult.messageId,
  );

  if (isDuplicate) {
    logAi("outbound_duplicate_ack", {
      businessId,
      conversationId: job.conversationId,
      jobId: job.aiReplyJobId,
      providerMessageId,
      attempt: job.attemptCount,
    }, logger);
  }

  const sentAt = new Date();
  const freshJob = await getJob({ businessId, jobId: job.aiReplyJobId });
  const usageModel = freshJob?.generatedModel || modelName;

  // Pre-TX fence: lost lease must not begin message/usage finalization.
  if (!(await requireLiveLease("before_finalize"))) {
    return { status: "LEASE_LOST", errorCode: "LEASE_LOST" };
  }

  try {
    await withTransaction(async (trx) => {
      // In-TX ownership lock FIRST — stale lease rolls back all side effects.
      await assertJobLeaseOwned({
        businessId,
        jobId: job.aiReplyJobId,
        leaseToken: leaseToken!,
        trx,
      });

      const { inserted } = await messagingRepo.insertMessageIdempotent(
        {
          businessId,
          conversationId: job.conversationId,
          channelConnectionId: job.channelConnectionId,
          contactId: job.contactId,
          direction: "OUTBOUND",
          provider: "baileys",
          origin: "AI",
          actorName: "AI",
          providerMessageId,
          contentType: "TEXT",
          textContent: replyText,
          providerTimestampUtc: sentAt,
          receivedAtUtc: sentAt,
        },
        trx,
      );
      await messagingRepo.touchConversationOutbound(
        {
          businessId,
          conversationId: job.conversationId,
          at: sentAt,
        },
        trx,
      );
      // Fenced complete throws AiJobLeaseLostError on zero rows (never silent false).
      await completeJob({
        businessId,
        jobId: job.aiReplyJobId,
        status: "SENT",
        outboundProviderMessageId: providerMessageId,
        leaseToken: leaseToken!,
        trx,
      });
      // Consume reservations (counter already committed at reserve; no second increment).
      await consumeQuotaReservation({
        businessId,
        eventType: USAGE_EVENT_AI_REPLY,
        reservationKey: aiKey,
        metadata: { jobId: job.aiReplyJobId, model: usageModel },
        trx,
      });
      await consumeQuotaReservation({
        businessId,
        eventType: USAGE_EVENT_WHATSAPP_OUTBOUND,
        reservationKey: waKey,
        metadata: {
          jobId: job.aiReplyJobId,
          providerMessageId,
        },
        trx,
      });
      void inserted;
    });
  } catch (error) {
    if (isAiJobLeaseLostError(error)) {
      markLeaseLostLocally();
      logAi("lease_lost", {
        businessId,
        jobId: job.aiReplyJobId,
        phase: "finalize_sent",
      }, logger);
      return { status: "LEASE_LOST", errorCode: "LEASE_LOST" };
    }
    throw error;
  }

  logAi("sent", {
    businessId,
    conversationId: job.conversationId,
    jobId: job.aiReplyJobId,
    model: usageModel,
    latencyMs: genLatency,
    providerMessageId,
  }, logger);

  // Refresh the rolling summary after the reply is durably sent, so
  // summarization latency/cost never delays the customer and a failure here
  // cannot change the outcome. Count-based planning makes the next reply
  // retry automatically if this attempt is lost.
  if (memoryPort) {
    try {
      const refresh = await memoryPort.refreshIfDue({
        businessId,
        conversationId: job.conversationId,
        historyWindowMessages: MAX_HISTORY_MESSAGES,
      });
      if (refresh.status !== "not_due") {
        logAi("memory_refreshed", {
          businessId,
          conversationId: job.conversationId,
          jobId: job.aiReplyJobId,
          status: refresh.status,
          // Primary + fallback on fallback_updated; zero when not due.
          summarizerCalls: refresh.status === "fallback_updated" ? 2 : 1,
        }, logger);
      }
    } catch {
      logAi("memory_refresh_failed", {
        businessId,
        conversationId: job.conversationId,
        jobId: job.aiReplyJobId,
      }, logger);
    }
  }

  // Extract customer facts from the closed segment after the reply is
  // durably sent (watermark-batched; see customer-fact-service). A
  // failure here cannot change the outcome; the watermark simply does
  // not advance and the next reply retries.
  if (customerFactPort) {
    try {
      const extraction = await customerFactPort.extractAfterConversationClose({
        businessId,
        contactId: job.contactId,
        conversationId: job.conversationId,
      });
      if (extraction.status !== "not_due") {
        logAi("customer_facts_extracted", {
          businessId,
          conversationId: job.conversationId,
          jobId: job.aiReplyJobId,
          status: extraction.status,
          inserted: extraction.inserted,
          superseded: extraction.superseded,
          invalidated: extraction.invalidated,
          rejected: extraction.rejected,
          extractorCalls: extraction.status === "fallback_extracted" ? 2 : 1,
        }, logger);
      }
    } catch {
      logAi("customer_facts_extract_failed", {
        businessId,
        conversationId: job.conversationId,
        jobId: job.aiReplyJobId,
      }, logger);
    }
  }

  return { status: "SENT" };
}
