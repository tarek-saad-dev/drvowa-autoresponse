/**
 * Milestone 1 — conversation memory orchestration for the reply path.
 *
 * Load (before generation) is a single indexed read; refresh (after a
 * successful send, so it never adds latency to the customer's reply) folds
 * messages that aged out of the verbatim history window into the rolling
 * summary and the deterministic slots. Both are fail-open at the caller:
 * memory must never block or break a reply.
 */

import { normalizeUuid } from "@/lib/ids/uuid";

import {
  deterministicSummarizer,
  extractSlotsFromMessages,
  mergeSlots,
  planSummaryRefresh,
  sanitizeSummaryText,
  type ConversationMemoryContext,
  type ConversationSummarizer,
  type MemoryMessage,
} from "./conversation-memory";
import {
  countEligibleTextMessages,
  getConversationMemory,
  listEligibleTextMessagesRange,
  upsertConversationMemory,
  type StoredConversationMemory,
} from "./conversation-memory-repository";
import { createGeminiConversationSummarizer } from "./gemini-summarizer";
import { createKeyedLease, type KeyedLease } from "./keyed-lease";

export type ConversationMemoryDeps = {
  getMemory: (params: {
    businessId: string;
    conversationId: string;
  }) => Promise<StoredConversationMemory | null>;
  upsertMemory: (params: {
    businessId: string;
    conversationId: string;
    summaryText: string;
    summarizedMessageCount: number;
    slots: StoredConversationMemory["slots"];
  }) => Promise<void>;
  countMessages: (params: {
    businessId: string;
    conversationId: string;
  }) => Promise<number>;
  listMessagesRange: (params: {
    businessId: string;
    conversationId: string;
    offset: number;
    limit: number;
  }) => Promise<MemoryMessage[]>;
  /** Primary summarizer; deterministic fallback is applied on any failure. */
  summarizer: ConversationSummarizer;
  fallbackSummarizer?: ConversationSummarizer;
  /** Per-conversation refresh exclusion; injectable for tests. */
  lease?: KeyedLease;
};

export type ConversationMemoryPort = {
  loadForReply: (params: {
    businessId: string;
    conversationId: string;
    recentMessages: MemoryMessage[];
  }) => Promise<ConversationMemoryContext | null>;
  refreshIfDue: (params: {
    businessId: string;
    conversationId: string;
    historyWindowMessages: number;
  }) => Promise<{
    status: "not_due" | "updated" | "fallback_updated" | "in_progress" | "failed_open";
  }>;
};

export function createConversationMemoryPort(
  deps: ConversationMemoryDeps,
): ConversationMemoryPort {
  const fallback = deps.fallbackSummarizer ?? deterministicSummarizer;
  const lease = deps.lease ?? createKeyedLease();

  // A summary stored for another tenant/conversation (identical
  // conversation id across tenants) is treated as absent: never
  // injected, and never folded into this tenant's next summary.
  const inScope = (
    stored: StoredConversationMemory | null,
    params: { businessId: string; conversationId: string },
  ): StoredConversationMemory | null =>
    stored
    && typeof stored.businessId === "string"
    && typeof stored.conversationId === "string"
    && normalizeUuid(stored.businessId) === normalizeUuid(params.businessId)
    && normalizeUuid(stored.conversationId)
      === normalizeUuid(params.conversationId)
      ? stored
      : null;

  return {
    async loadForReply(params) {
      const stored = inScope(await deps.getMemory(params), params);
      // Corrupt stored row (non-string summary / non-object slots) must
      // degrade to no memory, never crash the reply that loads it.
      if (
        stored
        && (typeof stored.summaryText !== "string"
          || !stored.slots
          || typeof stored.slots !== "object")
      ) {
        return null;
      }
      // No stored summary yet (short conversation, or first long one before
      // its post-send refresh): inject nothing, keeping short-thread prompts
      // byte-identical to the pre-memory baseline.
      if (!stored) return null;
      return {
        summaryText: stored.summaryText,
        // Recent customer corrections override folded slots immediately,
        // without waiting for those messages to age into the summary.
        slots: mergeSlots(
          stored.slots,
          extractSlotsFromMessages(params.recentMessages),
        ),
      };
    },

    async refreshIfDue(params) {
      const leaseKey = `summary-refresh:${params.businessId}:${params.conversationId}`;
      if (!lease.tryAcquire(leaseKey)) return { status: "in_progress" };
      try {
        return await refreshSegment(params);
      } catch {
        // Fail-open at the port: summarizer + fallback + DB failures all
        // report failed_open; the count-based plan retries next reply.
        return { status: "failed_open" };
      } finally {
        lease.release(leaseKey);
      }
    },
  };

  async function refreshSegment(
    params: Parameters<ConversationMemoryPort["refreshIfDue"]>[0],
  ): Promise<{ status: "not_due" | "updated" | "fallback_updated" }> {
      const [rawStored, totalMessages] = await Promise.all([
        deps.getMemory(params),
        deps.countMessages(params),
      ]);
      const stored = inScope(rawStored, params);
      const summarizedMessageCount = stored?.summarizedMessageCount ?? 0;
      const plan = planSummaryRefresh({
        totalMessages,
        summarizedMessageCount,
        historyWindowMessages: params.historyWindowMessages,
      });
      if (!plan.due) return { status: "not_due" };

      const foldMessages = await deps.listMessagesRange({
        businessId: params.businessId,
        conversationId: params.conversationId,
        offset: plan.foldFrom,
        limit: plan.foldTo - plan.foldFrom,
      });
      if (foldMessages.length === 0) return { status: "not_due" };

      const input = {
        previousSummary: stored?.summaryText ?? null,
        messages: foldMessages,
        businessId: params.businessId,
      };
      let rawSummary: string;
      let usedFallback = false;
      try {
        rawSummary = await deps.summarizer.summarize(input);
      } catch {
        rawSummary = await fallback.summarize(input);
        usedFallback = true;
      }

      await deps.upsertMemory({
        businessId: params.businessId,
        conversationId: params.conversationId,
        summaryText: sanitizeSummaryText(rawSummary),
        // Advance by what was actually folded, not the planned target, so a
        // short read (concurrent purge) never skips messages silently.
        summarizedMessageCount: plan.foldFrom + foldMessages.length,
        slots: extractSlotsFromMessages(foldMessages, stored?.slots ?? {}),
      });
      return { status: usedFallback ? "fallback_updated" : "updated" };
  }
}

let defaultPort: ConversationMemoryPort | null = null;

/**
 * Production port: Gemini summarizer when a key is configured, deterministic
 * extractive summarizer otherwise (and as fallback on any Gemini failure).
 * The summarizer is constructed lazily per refresh so a missing key or a
 * pre-migration database never breaks module import or the reply path.
 */
export function getDefaultConversationMemoryPort(): ConversationMemoryPort {
  if (defaultPort) return defaultPort;
  defaultPort = createConversationMemoryPort({
    getMemory: getConversationMemory,
    upsertMemory: upsertConversationMemory,
    countMessages: countEligibleTextMessages,
    listMessagesRange: listEligibleTextMessagesRange,
    summarizer: {
      async summarize(input) {
        if (!process.env.GEMINI_API_KEY?.trim()) {
          return deterministicSummarizer.summarize(input);
        }
        return createGeminiConversationSummarizer({
          businessId: input.businessId,
        }).summarize(input);
      },
    },
  });
  return defaultPort;
}
