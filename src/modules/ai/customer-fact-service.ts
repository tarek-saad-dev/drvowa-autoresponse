/**
 * Milestone 4 — customer fact memory orchestration for the reply path.
 *
 * Load (before generation) is one indexed read rendered into a budgeted,
 * confidence/recency-ranked block. Extraction runs AFTER a successful
 * send — the conversation-segment close — in batches gated by a
 * per-conversation watermark, so it never adds latency to the customer's
 * reply and never reprocesses the same messages. WhatsApp conversations
 * have no explicit close event in this product, so "close" is the batch
 * boundary: once EXTRACTION_BATCH_MESSAGES new AI-eligible messages have
 * accumulated since the watermark, that segment is extracted. An explicit
 * force entry point exists for a future real close signal / manual run.
 *
 * Both directions are fail-open at the caller: memory must never block or
 * break a reply, and a pre-migration database (no TblCustomerFact yet)
 * simply means no facts this turn.
 */

import { normalizeUuid } from "@/lib/ids/uuid";

import type { MemoryMessage } from "./conversation-memory";
import {
  countEligibleTextMessages,
  listEligibleTextMessagesRange,
} from "./conversation-memory-repository";
import {
  deterministicFactExtractor,
  formatCustomerFactsBlock,
  planFactOps,
  validateExtractionOps,
  type CustomerFact,
  type CustomerFactExtractor,
  type PlannedFactAction,
} from "./customer-facts";
import {
  applyCustomerFactPlan,
  getExtractionWatermark,
  listActiveCustomerFacts,
  setExtractionWatermark,
  type ApplyFactPlanResult,
} from "./customer-fact-repository";
import { createGeminiCustomerFactExtractor } from "./gemini-customer-fact-extractor";
import { createKeyedLease, type KeyedLease } from "./keyed-lease";

/** New eligible messages needed before a segment is extracted. */
export const FACT_EXTRACTION_BATCH_MESSAGES = 6;
/** Bound one extraction so a huge backlog folds over several replies. */
export const MAX_FACT_EXTRACTION_MESSAGES = 60;

export type CustomerFactDeps = {
  listActiveFacts: (params: {
    businessId: string;
    contactId: string;
  }) => Promise<CustomerFact[]>;
  applyPlan: (params: {
    businessId: string;
    contactId: string;
    source: "CONVERSATION" | "OWNER_EDIT" | "SYSTEM";
    sourceConversationId: string | null;
    actions: PlannedFactAction[];
    now?: Date;
  }) => Promise<ApplyFactPlanResult>;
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
  getWatermark: (params: {
    businessId: string;
    conversationId: string;
  }) => Promise<number>;
  setWatermark: (params: {
    businessId: string;
    contactId: string;
    conversationId: string;
    extractedMessageCount: number;
  }) => Promise<void>;
  /** Primary extractor; deterministic fallback is applied on any failure. */
  extractor: CustomerFactExtractor;
  fallbackExtractor?: CustomerFactExtractor;
  now?: () => Date;
  /** Per-customer extraction exclusion; injectable for tests. */
  lease?: KeyedLease;
};

export type CustomerFactExtractionResult = {
  status: "not_due" | "extracted" | "fallback_extracted" | "in_progress" | "failed_open";
  inserted: number;
  superseded: number;
  invalidated: number;
  rejected: number;
};

export type CustomerFactPort = {
  /** Budgeted injection block, or null when nothing is injectable. */
  loadBlockForReply: (params: {
    businessId: string;
    contactId: string;
  }) => Promise<string | null>;
  /**
   * Extract facts from the closed segment since the watermark.
   * force=true extracts whatever is pending (explicit conversation close).
   */
  extractAfterConversationClose: (params: {
    businessId: string;
    contactId: string;
    conversationId: string;
    force?: boolean;
  }) => Promise<CustomerFactExtractionResult>;
};

export function createCustomerFactPort(deps: CustomerFactDeps): CustomerFactPort {
  const fallback = deps.fallbackExtractor ?? deterministicFactExtractor;
  const now = deps.now ?? (() => new Date());
  const lease = deps.lease ?? createKeyedLease();
  const empty = (status: CustomerFactExtractionResult["status"]) => ({
    status,
    inserted: 0,
    superseded: 0,
    invalidated: 0,
    rejected: 0,
  });

  // Defense in depth behind the repository's SQL scope: a fact for
  // another tenant (or another contact reusing the same id) is never
  // injected or used to plan supersedes, whatever the loader returned.
  const inScope = (
    facts: CustomerFact[],
    params: { businessId: string; contactId: string },
  ) =>
    facts.filter(
      (fact) =>
        normalizeUuid(fact.businessId) === normalizeUuid(params.businessId)
        && normalizeUuid(fact.contactId) === normalizeUuid(params.contactId),
    );

  return {
    async loadBlockForReply(params) {
      const facts = inScope(await deps.listActiveFacts(params), params);
      return formatCustomerFactsBlock(facts, now(), undefined, params);
    },

    async extractAfterConversationClose(params) {
      // Same-customer concurrency: a second extraction while one is in
      // flight skips instead of double-paying the model / racing rows.
      // Watermark untouched, so the next reply retries the segment.
      const leaseKey = `fact-extract:${params.businessId}:${params.contactId}`;
      if (!lease.tryAcquire(leaseKey)) return empty("in_progress");
      try {
        return await extractSegment(params);
      } catch {
        // Fail-open at the port itself (not only the caller): extraction
        // is post-send best-effort; a DB/model/fallback failure reports
        // failed_open and leaves the watermark for the next reply.
        return empty("failed_open");
      } finally {
        lease.release(leaseKey);
      }
    },
  };

  async function extractSegment(
    params: Parameters<CustomerFactPort["extractAfterConversationClose"]>[0],
  ): Promise<CustomerFactExtractionResult> {
      const [watermark, totalMessages] = await Promise.all([
        deps.getWatermark(params),
        deps.countMessages(params),
      ]);
      const pending = totalMessages - watermark;
      const due =
        pending > 0
        && (params.force === true || pending >= FACT_EXTRACTION_BATCH_MESSAGES);
      if (!due) {
        return {
          status: "not_due",
          inserted: 0,
          superseded: 0,
          invalidated: 0,
          rejected: 0,
        };
      }

      const foldCount = Math.min(pending, MAX_FACT_EXTRACTION_MESSAGES);
      const messages = await deps.listMessagesRange({
        businessId: params.businessId,
        conversationId: params.conversationId,
        offset: watermark,
        limit: foldCount,
      });
      if (messages.length === 0) {
        return {
          status: "not_due",
          inserted: 0,
          superseded: 0,
          invalidated: 0,
          rejected: 0,
        };
      }

      const activeFacts = inScope(await deps.listActiveFacts(params), params);
      const input = { messages, activeFacts, businessId: params.businessId };
      let rawOps;
      let usedFallback = false;
      try {
        rawOps = await deps.extractor.extract(input);
      } catch {
        // If the deterministic fallback also throws, the wrapper reports
        // failed_open; the watermark stays put for the next reply.
        rawOps = await fallback.extract(input);
        usedFallback = true;
      }

      // Re-validate whatever the extractor returned: the Gemini path
      // already validates during parsing, the deterministic path and any
      // injected fake go through the same allowlist/screening/confidence
      // gate here, so no extractor can store a sensitive fact.
      const { ops, rejected } = validateExtractionOps(rawOps);
      const at = now();
      const actions = planFactOps({ activeFacts, ops, now: at });
      const applied = await deps.applyPlan({
        businessId: params.businessId,
        contactId: params.contactId,
        source: "CONVERSATION",
        sourceConversationId: params.conversationId,
        actions,
        now: at,
      });

      // Advance by what was actually read, even when every op was
      // rejected: re-extracting the same segment forever would re-pay
      // the model and re-encounter the same sensitive content. A short
      // read (concurrent purge) advances only by the messages seen.
      await deps.setWatermark({
        businessId: params.businessId,
        contactId: params.contactId,
        conversationId: params.conversationId,
        extractedMessageCount: watermark + messages.length,
      });

      return {
        status: usedFallback ? "fallback_extracted" : "extracted",
        inserted: applied.insertedIds.length,
        superseded: applied.supersededIds.length,
        invalidated: applied.invalidatedIds.length,
        rejected: rejected.length,
      };
  }
}

let defaultPort: CustomerFactPort | null = null;

/**
 * Production port: Gemini extractor when a key is configured,
 * deterministic extractor otherwise (and as fallback on any Gemini
 * failure). Constructed lazily so a missing key or a pre-migration
 * database never breaks module import or the reply path.
 */
export function getDefaultCustomerFactPort(): CustomerFactPort {
  if (defaultPort) return defaultPort;
  defaultPort = createCustomerFactPort({
    listActiveFacts: listActiveCustomerFacts,
    applyPlan: applyCustomerFactPlan,
    countMessages: countEligibleTextMessages,
    listMessagesRange: listEligibleTextMessagesRange,
    getWatermark: getExtractionWatermark,
    setWatermark: setExtractionWatermark,
    extractor: {
      async extract(input) {
        if (!process.env.GEMINI_API_KEY?.trim()) {
          return deterministicFactExtractor.extract(input);
        }
        return createGeminiCustomerFactExtractor({
          businessId: input.businessId,
        }).extract(input);
      },
    },
  });
  return defaultPort;
}
