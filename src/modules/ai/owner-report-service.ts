/**
 * Milestone 5/6 — load tenant data for the weekly owner report.
 * Generation only: this module never sends anything. Each section is
 * fail-open — a missing table (migration 119/120/121 not applied yet)
 * marks that section unavailable instead of failing the whole report.
 */

import { query, sql } from "@/lib/db";
import { listItems, listItemsDueForReview } from "@/modules/knowledge/service";
import { filterCurrentlyValidKnowledge } from "@/modules/knowledge/validity";

import {
  countActiveCustomerFacts,
  countFactClosuresSince,
  listRecentComplaintFacts,
} from "./customer-fact-repository";
import { clusterGapEvents, knowledgeTokenSets } from "./knowledge-gap";
import {
  listKnowledgeGapDrafts,
  listKnowledgeGapEvents,
} from "./knowledge-gap-repository";
import {
  buildOwnerWeeklyReport,
  type OwnerWeeklyReport,
} from "./owner-report";

async function countRows(
  table: string,
  businessId: string,
): Promise<number | null> {
  try {
    const result = await query<{ Total: number }>(
      `SELECT COUNT(*) AS Total FROM dbo.${table} WHERE BusinessID = @businessId`,
      [{ name: "businessId", type: sql.UniqueIdentifier, value: businessId }],
    );
    return Number(result.recordset[0]?.Total ?? 0);
  } catch {
    return null;
  }
}

export async function generateOwnerWeeklyReport(params: {
  businessId: string;
  now?: Date;
}): Promise<OwnerWeeklyReport> {
  const now = params.now ?? new Date();
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
  const twoWeeksAgo = new Date(now.getTime() - 14 * 86_400_000);
  const unavailableSections: string[] = [];

  const items = await listItems({
    businessId: params.businessId,
    includeInactive: true,
  }).catch(() => {
    unavailableSections.push("المعرفة");
    return [];
  });
  const valid = filterCurrentlyValidKnowledge(items, now);
  const validIds = new Set(valid.map((item) => item.knowledgeItemId));
  const stale = items.filter((item) => !validIds.has(item.knowledgeItemId));

  const [thisWeekEvents, previousWeekEvents] = await Promise.all([
    listKnowledgeGapEvents({
      businessId: params.businessId,
      sinceUtc: weekAgo,
    }).catch(() => {
      unavailableSections.push("فجوات المعرفة");
      return [];
    }),
    listKnowledgeGapEvents({
      businessId: params.businessId,
      sinceUtc: twoWeeksAgo,
      untilUtc: weekAgo,
    }).catch(() => []),
  ]);
  const context = {
    validItemTokenSets: knowledgeTokenSets(valid),
    staleItemTokenSets: knowledgeTokenSets(stale),
  };
  const clusters = clusterGapEvents(thisWeekEvents, context);
  const previousWeekClusters = clusterGapEvents(previousWeekEvents, context);

  const pendingDrafts = await listKnowledgeGapDrafts({
    businessId: params.businessId,
    status: "PENDING",
  }).catch(() => {
    if (!unavailableSections.includes("فجوات المعرفة")) {
      unavailableSections.push("مسودات الفجوات");
    }
    return [];
  });

  const complaintFacts = await listRecentComplaintFacts({
    businessId: params.businessId,
    sinceUtc: weekAgo,
  }).catch(() => {
    unavailableSections.push("شكاوى ذاكرة العملاء");
    return [];
  });

  const expiring = await listItemsDueForReview({
    businessId: params.businessId,
    now,
    withinDays: 14,
  }).catch(() => {
    unavailableSections.push("المعلومات قاربة الانتهاء");
    return [];
  });

  const [
    activeCustomerFacts,
    conversationMemories,
    knowledgeEmbeddings,
    consolidationClosures,
  ] = await Promise.all([
    countActiveCustomerFacts({ businessId: params.businessId }).catch(
      () => null,
    ),
    countRows("TblConversationMemory", params.businessId),
    countRows("TblKnowledgeEmbedding", params.businessId),
    // Weekly consolidation reflection; fail-open to an unavailable
    // section before migration 120, like every other report section.
    countFactClosuresSince({
      businessId: params.businessId,
      sinceUtc: weekAgo,
    }).catch(() => {
      unavailableSections.push("توحيد ذاكرة العملاء");
      return null;
    }),
  ]);

  return buildOwnerWeeklyReport({
    now,
    clusters,
    previousWeekClusters,
    complaints: complaintFacts.map((fact) => ({
      value: fact.value,
      validFromUtc: fact.validFromUtc,
      confidence: fact.confidence,
    })),
    expiringSoon: expiring.map((entry) => ({
      title: entry.item.title,
      reasons: entry.reasons,
      dueAtUtc: entry.dueAtUtc,
    })),
    memory: {
      gapEventsThisWeek: thisWeekEvents.length,
      gapEventsPreviousWeek: previousWeekEvents.length,
      gapClusters: clusters.length,
      pendingDrafts: pendingDrafts.length,
      activeCustomerFacts,
      conversationMemories,
      knowledgeItemsActive: items.filter((item) => item.isActive).length,
      knowledgeItemsValidNow: valid.length,
      knowledgeEmbeddings,
    },
    consolidationClosures,
    unavailableSections,
  });
}
