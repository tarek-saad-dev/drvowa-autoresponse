/**
 * Milestone 5 — knowledge-gap service: reply-path recording port,
 * cluster/draft generation, and human approval.
 *
 * Recording is fail-open at the caller (orchestrator): a missing table
 * (migration 121 not applied) or DB error must never block or break a
 * reply. Drafts are proposals only — approval requires the owner to
 * replace the placeholder with a real answer and creates an INACTIVE
 * knowledge item, so nothing reaches customers without a second,
 * explicit activation in the knowledge manager.
 */

import type { KnowledgeCategory } from "@/constants/knowledge";
import { normalizeUuid } from "@/lib/ids/uuid";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@/lib/tenancy/errors";
import { createItem, listItems } from "@/modules/knowledge/service";
import { filterCurrentlyValidKnowledge } from "@/modules/knowledge/validity";

import {
  clusterGapEvents,
  detectGapSignal,
  detectRephrase,
  draftProposalFromCluster,
  gapQuestionHash,
  isKnowledgeGapRecordingEnabled,
  knowledgeTokenSets,
  MIN_DRAFT_CLUSTER_VOLUME,
  type GapCluster,
  type GapEventType,
} from "./knowledge-gap";
import {
  getKnowledgeGapDraft,
  insertKnowledgeGapEvent,
  listKnowledgeGapDrafts,
  listKnowledgeGapEvents,
  reviewKnowledgeGapDraft,
  upsertKnowledgeGapDraft,
  type KnowledgeGapDraft,
} from "./knowledge-gap-repository";

export type { KnowledgeGapDraft };

/** Injectable recording port for the orchestrator (tests / disabling). */
export interface KnowledgeGapPort {
  recordSelectionGap(params: {
    businessId: string;
    conversationId: string;
    query: string;
    mode: "hybrid" | "hybrid-abstain" | "lexical-fallback";
    reason?: string;
    selectedCount: number;
    bestKeywordScore?: number;
    bestVectorSimilarity?: number | null;
    recentMessages: Array<{
      direction: string;
      textContent: string | null;
    }>;
  }): Promise<GapEventType[]>;
  recordEscalationGap(params: {
    businessId: string;
    conversationId: string;
    query: string;
    reason: string;
  }): Promise<void>;
}

export function createKnowledgeGapPort(deps?: {
  insertEvent?: typeof insertKnowledgeGapEvent;
}): KnowledgeGapPort {
  const insert = deps?.insertEvent ?? insertKnowledgeGapEvent;
  return {
    async recordSelectionGap(params) {
      const recorded: GapEventType[] = [];
      const signal = detectGapSignal(params);
      if (signal) {
        await insert({
          businessId: params.businessId,
          conversationId: params.conversationId,
          eventType: signal.eventType,
          normalizedQuestion: signal.normalizedQuestion,
          questionHash: signal.questionHash,
          bestKeywordScore: params.bestKeywordScore ?? null,
          bestVectorSimilarity: params.bestVectorSimilarity ?? null,
          selectedCount: params.selectedCount,
          selectionMode: params.mode,
          reason: signal.reason,
        });
        recorded.push(signal.eventType);
      }
      const rephrase = detectRephrase(params.recentMessages);
      if (rephrase && rephrase !== signal?.normalizedQuestion) {
        await insert({
          businessId: params.businessId,
          conversationId: params.conversationId,
          eventType: "REPHRASE",
          normalizedQuestion: rephrase,
          questionHash: gapQuestionHash(rephrase),
          selectedCount: params.selectedCount,
          selectionMode: params.mode,
          reason: "customer_rephrase",
        });
        recorded.push("REPHRASE");
      }
      return recorded;
    },
    async recordEscalationGap(params) {
      const signal = detectGapSignal({
        query: params.query,
        mode: "hybrid-abstain",
        reason: params.reason,
        selectedCount: 0,
      });
      if (!signal) return;
      await insert({
        businessId: params.businessId,
        conversationId: params.conversationId,
        eventType: "ESCALATION",
        normalizedQuestion: signal.normalizedQuestion,
        questionHash: signal.questionHash,
        selectedCount: 0,
        selectionMode: null,
        reason: params.reason,
      });
    },
  };
}

let defaultPort: KnowledgeGapPort | null = null;

export function getDefaultKnowledgeGapPort(): KnowledgeGapPort | null {
  if (!isKnowledgeGapRecordingEnabled()) return null;
  defaultPort ??= createKnowledgeGapPort();
  return defaultPort;
}

// ---------------------------------------------------------------------------
// Clusters + drafts (owner surface)
// ---------------------------------------------------------------------------

export async function listGapClusters(params: {
  businessId: string;
  days?: number;
  now?: Date;
}): Promise<{ clusters: GapCluster[]; eventCount: number }> {
  const now = params.now ?? new Date();
  const days = Math.min(90, Math.max(1, params.days ?? 7));
  const since = new Date(now.getTime() - days * 86_400_000);
  const [rawEvents, rawItems] = await Promise.all([
    listKnowledgeGapEvents({ businessId: params.businessId, sinceUtc: since }),
    listItems({ businessId: params.businessId, includeInactive: true }),
  ]);
  // Defense in depth: foreign-tenant rows never enter clustering, even
  // if a loader returned them (identical ids across tenants).
  const inTenant = (businessId: string) =>
    normalizeUuid(businessId) === normalizeUuid(params.businessId);
  const events = rawEvents.filter((event) => inTenant(event.businessId));
  const items = rawItems.filter((item) => inTenant(item.businessId));
  const valid = filterCurrentlyValidKnowledge(items, now);
  const validIds = new Set(valid.map((item) => item.knowledgeItemId));
  const stale = items.filter((item) => !validIds.has(item.knowledgeItemId));
  const clusters = clusterGapEvents(events, {
    validItemTokenSets: knowledgeTokenSets(valid),
    staleItemTokenSets: knowledgeTokenSets(stale),
  });
  return { clusters, eventCount: events.length };
}

/**
 * Generate/refresh PENDING drafts for clusters at or above the volume
 * threshold (out-of-scope clusters never become drafts). Idempotent:
 * decided drafts are untouched by the repository upsert.
 */
export async function ensureGapDrafts(params: {
  businessId: string;
  clusters: GapCluster[];
  minVolume?: number;
}): Promise<number> {
  const minVolume = params.minVolume ?? MIN_DRAFT_CLUSTER_VOLUME;
  let proposed = 0;
  for (const cluster of params.clusters) {
    if (cluster.volume < minVolume) continue;
    if (cluster.cause === "OUT_OF_SCOPE") continue;
    await upsertKnowledgeGapDraft({
      businessId: params.businessId,
      proposal: draftProposalFromCluster(cluster),
    });
    proposed += 1;
  }
  return proposed;
}

export async function listOwnerGapQueue(params: {
  businessId: string;
  days?: number;
}): Promise<{
  clusters: GapCluster[];
  drafts: KnowledgeGapDraft[];
  eventCount: number;
}> {
  const { clusters, eventCount } = await listGapClusters(params);
  await ensureGapDrafts({ businessId: params.businessId, clusters });
  const drafts = (
    await listKnowledgeGapDrafts({
      businessId: params.businessId,
      status: "PENDING",
    })
  ).filter(
    (draft) =>
      normalizeUuid(draft.businessId) === normalizeUuid(params.businessId),
  );
  return { clusters, drafts, eventCount };
}

/**
 * Approve a draft into an INACTIVE knowledge item. The owner must supply
 * the real answer (edited title/content/category from the UI); content
 * still carrying the placeholder, or empty, is refused — the system
 * never invents the answer it failed to retrieve.
 */
export async function approveGapDraft(params: {
  businessId: string;
  userId: string;
  draftId: string;
  title?: string;
  content: string;
  category?: KnowledgeCategory;
}): Promise<{ draft: KnowledgeGapDraft; knowledgeItemId: string }> {
  const draft = await getKnowledgeGapDraft(params);
  if (
    !draft
    || normalizeUuid(draft.businessId) !== normalizeUuid(params.businessId)
    || normalizeUuid(draft.id) !== normalizeUuid(params.draftId)
  ) {
    throw new NotFoundError("مسودة الفجوة غير موجودة");
  }
  if (draft.status !== "PENDING") {
    throw new ConflictError("تمت مراجعة هذه المسودة بالفعل");
  }
  const content = params.content.trim();
  if (content.length < 10 || content.includes("[اكتب")) {
    throw new ValidationError(
      "اكتب الإجابة الصحيحة كاملة قبل الاعتماد — لا يمكن اعتماد مسودة بلا إجابة حقيقية",
    );
  }
  const item = await createItem({
    businessId: params.businessId,
    category: params.category ?? draft.category,
    title: (params.title?.trim() || draft.title).slice(0, 300),
    content,
    aliases: draft.aliases,
    isActive: false,
  });
  const reviewed = await reviewKnowledgeGapDraft({
    businessId: params.businessId,
    draftId: params.draftId,
    status: "APPROVED",
    approvedKnowledgeItemId: item.knowledgeItemId,
    reviewedByUserId: params.userId,
  });
  if (!reviewed) {
    // Lost a race with another reviewer: the inactive item stays as a
    // harmless draft item, but the decision conflict is surfaced.
    throw new ConflictError("تمت مراجعة هذه المسودة بالفعل");
  }
  return {
    draft: { ...draft, status: "APPROVED", approvedKnowledgeItemId: item.knowledgeItemId },
    knowledgeItemId: item.knowledgeItemId,
  };
}

export async function rejectGapDraft(params: {
  businessId: string;
  userId: string;
  draftId: string;
}): Promise<{ draft: KnowledgeGapDraft }> {
  const draft = await getKnowledgeGapDraft(params);
  if (
    !draft
    || normalizeUuid(draft.businessId) !== normalizeUuid(params.businessId)
    || normalizeUuid(draft.id) !== normalizeUuid(params.draftId)
  ) {
    throw new NotFoundError("مسودة الفجوة غير موجودة");
  }
  if (draft.status !== "PENDING") {
    throw new ConflictError("تمت مراجعة هذه المسودة بالفعل");
  }
  const reviewed = await reviewKnowledgeGapDraft({
    businessId: params.businessId,
    draftId: params.draftId,
    status: "REJECTED",
    reviewedByUserId: params.userId,
  });
  if (!reviewed) throw new ConflictError("تمت مراجعة هذه المسودة بالفعل");
  return { draft: { ...draft, status: "REJECTED" } };
}

export function serializeGapCluster(cluster: GapCluster) {
  return {
    clusterKey: cluster.clusterKey,
    representativeQuestion: cluster.representativeQuestion,
    variants: cluster.variants,
    volume: cluster.volume,
    eventTypeCounts: cluster.eventTypeCounts,
    firstSeenUtc: cluster.firstSeenUtc.toISOString(),
    lastSeenUtc: cluster.lastSeenUtc.toISOString(),
    cause: cluster.cause,
    causeReason: cluster.causeReason,
    priorityScore: cluster.priorityScore,
  };
}

export function serializeGapDraft(draft: KnowledgeGapDraft) {
  return {
    id: draft.id,
    clusterKey: draft.clusterKey,
    title: draft.title,
    content: draft.content,
    category: draft.category,
    aliases: draft.aliases,
    cause: draft.cause,
    volume: draft.volume,
    priorityScore: draft.priorityScore,
    status: draft.status,
    approvedKnowledgeItemId: draft.approvedKnowledgeItemId,
    createdAtUtc: draft.createdAtUtc.toISOString(),
    updatedAtUtc: draft.updatedAtUtc.toISOString(),
  };
}
