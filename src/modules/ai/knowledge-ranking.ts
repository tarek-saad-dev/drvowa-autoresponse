/**
 * Ranking factors over hybrid knowledge search (2026-12-23).
 *
 * Generative Agents scoring (relevance + recency + importance) and
 * MemoryBank forgetting/reinforcement, adapted as a REORDERING layer
 * only: factors re-rank hits that already cleared hybrid abstention
 * and sibling exclusion. They never add an item with no relevance
 * evidence, never delete an explicit fact, and never resurrect an
 * abstained selection — decay here is a ranking signal, not erasure
 * (validity/expiry stays with Milestone 2, fact invalidation with M4).
 *
 * Missing signals are neutral (0.5), so items without importance or
 * access data are neither rewarded nor punished against each other.
 * All weights default to 0 (off): a factor may only be enabled by
 * default when golden/adversarial measurement proves improvement —
 * see docs/eval/harden-eval-ranking-2026-12-23.md for the numbers
 * that kept every factor opt-in (no importance/access data source
 * exists in production yet, and recency was redundant with the
 * existing updatedAt tie-break while carrying policy-burial risk).
 */

export interface RankingSignals {
  updatedAtUtc: Date;
  /** Owner-assigned importance 0..1, when such data exists. */
  importance?: number | null;
  /** Retrieval/access count, when access tracking exists. */
  accessCount?: number | null;
  lastAccessedAtUtc?: Date | null;
}

export interface RankingWeights {
  recency?: number;
  importance?: number;
  memoryBank?: number;
}

export const NEUTRAL_FACTOR_SCORE = 0.5;
/** Knowledge recency half-life: a 90-day-old item scores 0.5. */
export const RECENCY_HALF_LIFE_DAYS = 90;

const DAY_MS = 86_400_000;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function ageDays(from: Date, now: Date): number {
  return Math.max(0, (now.getTime() - from.getTime()) / DAY_MS);
}

/** Exponential recency decay (Generative Agents), 1 = just updated. */
export function recencyScore(updatedAtUtc: Date, now: Date): number {
  return Math.pow(0.5, ageDays(updatedAtUtc, now) / RECENCY_HALF_LIFE_DAYS);
}

export function importanceScore(importance?: number | null): number {
  return importance === null || importance === undefined
    ? NEUTRAL_FACTOR_SCORE
    : clamp01(importance);
}

/**
 * MemoryBank retention: R = exp(-t / S), where memory strength S
 * grows with each recall (S = 7d · (1 + ln(1 + accesses))). A
 * frequently recalled item decays slowly; a once-accessed item fades
 * within weeks. No access data → neutral, never zero: absence of
 * tracking must not bury explicit knowledge.
 */
export function memoryBankScore(signals: RankingSignals, now: Date): number {
  if (!signals.lastAccessedAtUtc) return NEUTRAL_FACTOR_SCORE;
  const accesses = Math.max(0, signals.accessCount ?? 0);
  const strengthDays = 7 * (1 + Math.log1p(accesses));
  return clamp01(Math.exp(-ageDays(signals.lastAccessedAtUtc, now) / strengthDays));
}

export interface RankedHit<T> {
  item: T;
  rrfScore: number;
  rankingScore: number;
  factors: { relevance: number; recency: number; importance: number; memoryBank: number };
}

export function rankingWeightsEnabled(weights?: RankingWeights): boolean {
  return Boolean(
    weights
    && ((weights.recency ?? 0) > 0
      || (weights.importance ?? 0) > 0
      || (weights.memoryBank ?? 0) > 0),
  );
}

/**
 * Reorder fused hybrid hits by relevance (RRF normalized to the best
 * hit) plus weighted factors. Pure and deterministic: ties keep the
 * fused order. The input set is returned whole — trimming to the
 * reply limit is the caller's job, after reordering.
 */
export function applyRankingFactors<T extends RankingSignals>(
  hits: Array<{ item: T; rrfScore: number }>,
  weights: RankingWeights,
  now: Date,
): Array<RankedHit<T>> {
  const maxRrf = hits.reduce((max, hit) => Math.max(max, hit.rrfScore), 0);
  return hits
    .map((hit, index) => {
      const factors = {
        relevance: maxRrf > 0 ? hit.rrfScore / maxRrf : 0,
        recency: recencyScore(hit.item.updatedAtUtc, now),
        importance: importanceScore(hit.item.importance),
        memoryBank: memoryBankScore(hit.item, now),
      };
      const rankingScore =
        factors.relevance
        + (weights.recency ?? 0) * factors.recency
        + (weights.importance ?? 0) * factors.importance
        + (weights.memoryBank ?? 0) * factors.memoryBank;
      return { item: hit.item, rrfScore: hit.rrfScore, rankingScore, factors, index };
    })
    .sort((a, b) => b.rankingScore - a.rankingScore || a.index - b.index)
    .map((hit) => ({
      item: hit.item,
      rrfScore: hit.rrfScore,
      rankingScore: hit.rankingScore,
      factors: hit.factors,
    }));
}
