/**
 * Milestone 5 gap measurement: synthetic gap events with known clusters
 * and causes, run through the exact production clustering /
 * classification / draft-proposal path. Measures mechanics (typo-variant
 * clustering, cause heuristics, volume x cost ranking, draft gating) —
 * real gap quality needs production events after migration 121.
 */

import {
  clusterGapEvents,
  draftProposalFromCluster,
  gapQuestionHash,
  knowledgeTokenSets,
  MIN_DRAFT_CLUSTER_VOLUME,
  normalizeGapQuestion,
  type GapCause,
  type GapEventType,
  type KnowledgeGapEvent,
} from "../knowledge-gap";
import { kbFixtureItems } from "./retrieval-eval";

const EVAL_NOW = new Date("2026-12-23T12:00:00.000Z");

type SyntheticGapCase = {
  question: string;
  eventType: GapEventType;
  /** Expected cause of the cluster this event belongs to. */
  expectedCause: GapCause;
  /** Events sharing a group must land in one cluster. */
  group: string;
};

export const SYNTHETIC_GAP_CASES: SyntheticGapCase[] = [
  { question: "عندكوا باركينج؟", eventType: "ABSTENTION", expectedCause: "MISSING", group: "parking" },
  { question: "عندكو باركنج قريب؟", eventType: "ESCALATION", expectedCause: "MISSING", group: "parking" },
  { question: "فيه باركينج قريب من الفرع؟", eventType: "ABSTENTION", expectedCause: "MISSING", group: "parking" },
  { question: "سمعت عن عرض خصم كبير؟", eventType: "ABSTENTION", expectedCause: "STALE", group: "offer" },
  { question: "عرض الخصم لسه شغال؟", eventType: "REPHRASE", expectedCause: "STALE", group: "offer" },
  { question: "الطقس ايه النهارده؟", eventType: "ABSTENTION", expectedCause: "OUT_OF_SCOPE", group: "weather" },
  { question: "بتقبلوا فيزا ولا كاش؟", eventType: "ABSTENTION", expectedCause: "MISSING", group: "payment" },
  { question: "الدفع فيزا ولا كاش بس؟", eventType: "LOW_SCORE", expectedCause: "MISSING", group: "payment" },
];

export type GapEvalReport = {
  eventCount: number;
  clusterCount: number;
  /** Groups whose events all landed in a single cluster. */
  groupsClusteredCorrectly: number;
  groupsTotal: number;
  /** Clusters whose classified cause matches the expected cause. */
  causesCorrect: number;
  causesTotal: number;
  topCluster: { question: string; volume: number; cause: GapCause; priorityScore: number } | null;
  draftProposals: number;
  clusters: Array<{
    representativeQuestion: string;
    volume: number;
    cause: GapCause;
    priorityScore: number;
    variants: string[];
  }>;
};

export function runGapEval(
  cases: SyntheticGapCase[] = SYNTHETIC_GAP_CASES,
): GapEvalReport {
  const events: KnowledgeGapEvent[] = cases.map((gapCase, index) => {
    const normalizedQuestion = normalizeGapQuestion(gapCase.question);
    return {
      id: `gap-eval-${index}`,
      businessId: "golden-eval-business",
      conversationId: null,
      eventType: gapCase.eventType,
      normalizedQuestion,
      questionHash: gapQuestionHash(normalizedQuestion),
      bestKeywordScore: 0,
      bestVectorSimilarity: null,
      selectedCount: 0,
      selectionMode: "hybrid-abstain",
      reason: "below_threshold",
      createdAtUtc: new Date(EVAL_NOW.getTime() - index * 3_600_000),
    };
  });
  const clusters = clusterGapEvents(events, {
    validItemTokenSets: knowledgeTokenSets(kbFixtureItems()),
    staleItemTokenSets: [],
  });

  const clusterOfEvent = new Map<string, number>();
  clusters.forEach((cluster, clusterIndex) => {
    for (const event of cluster.events) clusterOfEvent.set(event.id, clusterIndex);
  });
  const groups = new Map<string, number[]>();
  cases.forEach((gapCase, index) => {
    const list = groups.get(gapCase.group) ?? [];
    list.push(index);
    groups.set(gapCase.group, list);
  });
  let groupsClusteredCorrectly = 0;
  for (const indexes of groups.values()) {
    const clusterIndexes = new Set(
      indexes.map((index) => clusterOfEvent.get(`gap-eval-${index}`)),
    );
    if (clusterIndexes.size === 1) groupsClusteredCorrectly += 1;
  }

  // Cause correctness per group: the cluster holding the group's first
  // event must carry the expected cause.
  let causesCorrect = 0;
  for (const [group, indexes] of groups) {
    const expected = cases[indexes[0]!]!.expectedCause;
    const cluster = clusters[clusterOfEvent.get(`gap-eval-${indexes[0]}`)!]!;
    void group;
    if (cluster.cause === expected) causesCorrect += 1;
  }

  const draftProposals = clusters.filter(
    (cluster) =>
      cluster.volume >= MIN_DRAFT_CLUSTER_VOLUME
      && cluster.cause !== "OUT_OF_SCOPE",
  ).map(draftProposalFromCluster).length;

  const top = clusters[0];
  return {
    eventCount: events.length,
    clusterCount: clusters.length,
    groupsClusteredCorrectly,
    groupsTotal: groups.size,
    causesCorrect,
    causesTotal: groups.size,
    topCluster: top
      ? {
          question: top.representativeQuestion,
          volume: top.volume,
          cause: top.cause,
          priorityScore: top.priorityScore,
        }
      : null,
    draftProposals,
    clusters: clusters.map((cluster) => ({
      representativeQuestion: cluster.representativeQuestion,
      volume: cluster.volume,
      cause: cluster.cause,
      priorityScore: cluster.priorityScore,
      variants: cluster.variants,
    })),
  };
}
