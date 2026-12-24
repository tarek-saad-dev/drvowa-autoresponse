import type { KnowledgeItem } from "@/types/domain";
import { normalizeUuid } from "@/lib/ids/uuid";
import {
  hashInput,
  normalizeForSearch,
  tokenize,
} from "@/modules/knowledge-ai/normalize";

import {
  cosineSimilarity,
  type EmbeddingProvider,
} from "./embedding-provider";
import {
  applyRankingFactors,
  rankingWeightsEnabled,
  type RankingWeights,
} from "./knowledge-ranking";
import {
  filterConflictingTitleSiblings,
  keywordRelevanceScore,
  meaningfulQueryTokens,
} from "./knowledge-retrieval";

/**
 * Hybrid Arabic knowledge search (Milestone 3).
 *
 * Keyword ranking (existing weighted overlap over normalized Arabic/Franco
 * tokens) and vector ranking (cosine over embeddings) are fused with
 * Reciprocal Rank Fusion (RRF, k=60), which needs no score calibration
 * between the two incomparable scales.
 *
 * Safety properties, enforced here rather than trusted from the caller:
 * - Tenant filter first: candidates from another business, or inactive
 *   items, are dropped before any ranking — even if the caller pre-filtered.
 * - Explicit abstention: when the best evidence is below threshold the
 *   result is `{ status: "abstain", action: "escalate" }` with diagnostics,
 *   never weak content dressed up as an answer.
 *
 * Wiring (integration): embeddings persist in TblKnowledgeEmbedding
 * (migration 119, prepared not applied) via knowledge-embedding-repository,
 * and knowledge-search-service connects this search to the reply path
 * fail-open (any gap → lexical selection; abstention → empty selection).
 * Thresholds below are golden-set calibrated with fake embeddings and must
 * be recalibrated with real Gemini embeddings on a test number.
 */

export const RRF_K = 60;
/**
 * Default minimum cosine similarity for vector evidence to count.
 * Calibrated 2026-12-23 on the 60-case golden set with the deterministic
 * fake embedding provider (docs/eval grid: minVector 0.55 with
 * minKeyword 1 / limit 6 gave 40/58 strict, traps 7/8, avg 4.53 items;
 * 0.1 gave 41/58 but more context and reliance on fake-vector evidence,
 * so the conservative 0.55 was chosen). Fake-embedding cosines are
 * NOT Gemini cosines: recalibrate on a test number with real embeddings
 * before relying on this threshold in production replies.
 */
export const DEFAULT_MIN_VECTOR_SIMILARITY = 0.55;
/**
 * Default minimum keyword score for lexical evidence to count.
 * Golden-set grid: raising it (3/5/8) only lost passes; 1 is calibrated.
 */
export const DEFAULT_MIN_KEYWORD_SCORE = 1;

export type KnowledgeSearchCandidate = Pick<
  KnowledgeItem,
  | "knowledgeItemId"
  | "businessId"
  | "category"
  | "title"
  | "content"
  | "topicKey"
  | "topicTitle"
  | "isActive"
  | "updatedAtUtc"
  | "aliases"
> & {
  /** Stored embedding for this item, if one has been computed. */
  embedding?: number[] | null;
  /** Hash of the text the stored embedding was computed from. */
  contentHash?: string | null;
  /** Ranking signals (knowledge-ranking.ts); absent = neutral. */
  importance?: number | null;
  accessCount?: number | null;
  lastAccessedAtUtc?: Date | null;
};

export interface HybridSearchHit {
  item: KnowledgeSearchCandidate;
  rrfScore: number;
  keywordScore: number;
  /** Null when no vector comparison was possible for this item. */
  vectorSimilarity: number | null;
  keywordRank: number | null;
  vectorRank: number | null;
}

export type HybridSearchResult =
  | {
      status: "ok";
      results: HybridSearchHit[];
      bestKeywordScore: number;
      bestVectorSimilarity: number | null;
    }
  | {
      status: "abstain";
      action: "escalate";
      reason: "below_threshold" | "no_candidates" | "empty_query";
      bestKeywordScore: number;
      bestVectorSimilarity: number | null;
      minKeywordScore: number;
      minVectorSimilarity: number;
    };

/**
 * Reciprocal Rank Fusion over ranked id lists (best first).
 * score(id) = Σ 1 / (k + rank), rank starting at 1. Pure and deterministic:
 * ties keep first-seen order across the input lists.
 */
export function fuseRankingsRrf(
  rankings: string[][],
  k: number = RRF_K,
): Array<{ id: string; rrfScore: number }> {
  const scores = new Map<string, number>();
  const firstSeen = new Map<string, number>();
  let order = 0;
  for (const ranking of rankings) {
    ranking.forEach((id, index) => {
      if (!firstSeen.has(id)) firstSeen.set(id, order++);
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + index + 1));
    });
  }
  return [...scores.entries()]
    .map(([id, rrfScore]) => ({ id, rrfScore }))
    .sort(
      (a, b) =>
        b.rrfScore - a.rrfScore
        || (firstSeen.get(a.id) ?? 0) - (firstSeen.get(b.id) ?? 0),
    );
}

export type EmbeddingTextInput = Pick<
  KnowledgeSearchCandidate,
  "title" | "content" | "topicTitle"
> &
  Partial<Pick<KnowledgeSearchCandidate, "aliases">>;

/**
 * Text that gets embedded for an item (contextual chunk, M5): topic,
 * title, owner aliases (customer phrasing), then the original content.
 * Aliases are context only — display/reply text uses original fields.
 * Category-label context was measured on the golden set (2026-12-23)
 * and was neutral (40/58, traps 7/8, same avg context) while forcing a
 * full re-embed via content-hash change, so it was NOT kept; aliases
 * cost nothing when absent (hash unchanged) and add vector evidence
 * for owner-entered customer phrasing. See docs/eval final report.
 */
export function embeddingInputText(item: EmbeddingTextInput): string {
  return [
    item.topicTitle?.trim(),
    item.title.trim(),
    (item.aliases ?? []).join(" ").trim() || undefined,
    item.content.trim(),
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * content_hash over the search-normalized embedding input. Cosmetic edits
 * (diacritics, tatweel, hamza/digit spelling) keep the same hash and skip
 * re-embedding; any real wording change produces a new hash.
 */
export function knowledgeContentHash(item: EmbeddingTextInput): string {
  return hashInput(normalizeForSearch(embeddingInputText(item)));
}

/** First row per knowledge-item id wins (ids are unique per tenant). */
function dedupeByItemId(
  items: KnowledgeSearchCandidate[],
): KnowledgeSearchCandidate[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const id = normalizeUuid(item.knowledgeItemId);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

export interface StoredEmbeddingRef {
  knowledgeItemId: string;
  contentHash: string;
  embeddingModel?: string | null;
}

export interface ReembeddingPlan {
  /** Active, in-tenant items whose embedding is missing or stale. */
  toEmbed: KnowledgeSearchCandidate[];
  unchangedIds: string[];
  /** Stored embeddings whose item is gone, inactive, or another tenant's. */
  orphanIds: string[];
}

/**
 * Decide what actually needs re-embedding: only new/changed items (by
 * content_hash, or a model switch), never the whole knowledge base.
 * Orphans are reported so the caller can delete them — a deleted source
 * lingering in the index is the worst kind of staleness.
 */
export function planReembedding(params: {
  businessId: string;
  items: KnowledgeSearchCandidate[];
  stored: StoredEmbeddingRef[];
  embeddingModel?: string;
}): ReembeddingPlan {
  const eligible = dedupeByItemId(
    params.items.filter(
      (item) =>
        normalizeUuid(item.businessId) === normalizeUuid(params.businessId)
        && item.isActive,
    ),
  );
  const eligibleIds = new Set(eligible.map((item) => item.knowledgeItemId));
  const storedById = new Map(params.stored.map((ref) => [ref.knowledgeItemId, ref]));

  const toEmbed: KnowledgeSearchCandidate[] = [];
  const unchangedIds: string[] = [];
  for (const item of eligible) {
    const ref = storedById.get(item.knowledgeItemId);
    const modelChanged = Boolean(
      params.embeddingModel
      && ref?.embeddingModel
      && ref.embeddingModel !== params.embeddingModel,
    );
    if (!ref || modelChanged || ref.contentHash !== knowledgeContentHash(item)) {
      toEmbed.push(item);
    } else {
      unchangedIds.push(item.knowledgeItemId);
    }
  }

  const orphanIds = params.stored
    .map((ref) => ref.knowledgeItemId)
    .filter((id) => !eligibleIds.has(id));

  return { toEmbed, unchangedIds, orphanIds };
}

export interface EmbeddedKnowledgeRecord {
  knowledgeItemId: string;
  businessId: string;
  contentHash: string;
  embedding: number[];
  embeddingModel: string;
  dimensions: number;
}

/**
 * Embed only the changed items (planReembedding) and return records for the
 * caller to persist. Persistence itself is intentionally out of scope for
 * this milestone — there is no embedding column yet.
 */
export async function embedChangedKnowledge(params: {
  businessId: string;
  items: KnowledgeSearchCandidate[];
  stored: StoredEmbeddingRef[];
  provider: EmbeddingProvider;
}): Promise<{
  records: EmbeddedKnowledgeRecord[];
  unchangedIds: string[];
  orphanIds: string[];
}> {
  const plan = planReembedding({
    businessId: params.businessId,
    items: params.items,
    stored: params.stored,
    embeddingModel: params.provider.model,
  });
  if (plan.toEmbed.length === 0) {
    return { records: [], unchangedIds: plan.unchangedIds, orphanIds: plan.orphanIds };
  }
  const vectors = await params.provider.embed(
    plan.toEmbed.map(embeddingInputText),
    "RETRIEVAL_DOCUMENT",
  );
  const records = plan.toEmbed.map((item, index) => ({
    knowledgeItemId: item.knowledgeItemId,
    businessId: params.businessId,
    contentHash: knowledgeContentHash(item),
    embedding: vectors[index]!,
    embeddingModel: params.provider.model,
    dimensions: params.provider.dimensions,
  }));
  return { records, unchangedIds: plan.unchangedIds, orphanIds: plan.orphanIds };
}

export async function searchKnowledgeHybrid(params: {
  businessId: string;
  query: string;
  candidates: KnowledgeSearchCandidate[];
  /** Precomputed query embedding; takes precedence over the provider. */
  queryEmbedding?: number[] | null;
  /** Used to embed the query (and optionally missing candidates). */
  embeddingProvider?: EmbeddingProvider;
  /**
   * Embed candidates that have no stored embedding, on the fly.
   * Reasonable for small knowledge bases until embeddings are persisted;
   * off by default so cost is always an explicit caller decision.
   */
  embedMissingCandidates?: boolean;
  limit?: number;
  rrfK?: number;
  minKeywordScore?: number;
  minVectorSimilarity?: number;
  /**
   * Generative-Agents / MemoryBank ranking factors over the fused
   * pool (knowledge-ranking.ts). Default off — enable only on
   * measured improvement; factors reorder evidence, never add it.
   */
  ranking?: RankingWeights;
  /** Injectable clock for ranking factors (tests/eval). */
  now?: Date;
}): Promise<HybridSearchResult> {
  const limit = params.limit ?? 8;
  const minKeywordScore = params.minKeywordScore ?? DEFAULT_MIN_KEYWORD_SCORE;
  const minVectorSimilarity =
    params.minVectorSimilarity ?? DEFAULT_MIN_VECTOR_SIMILARITY;

  // Tenant + activity filter BEFORE any ranking, always. Identical item
  // ids are deduped (first wins) so one row cannot double-rank or shadow
  // another in the id-keyed fusion maps below.
  const eligible = dedupeByItemId(
    params.candidates.filter(
      (item) =>
        normalizeUuid(item.businessId) === normalizeUuid(params.businessId)
        && item.isActive,
    ),
  );
  if (eligible.length === 0) {
    return {
      status: "abstain",
      action: "escalate",
      reason: "no_candidates",
      bestKeywordScore: 0,
      bestVectorSimilarity: null,
      minKeywordScore,
      minVectorSimilarity,
    };
  }

  const queryTokens = meaningfulQueryTokens(params.query);
  let queryEmbedding = params.queryEmbedding ?? null;
  if (!queryEmbedding && params.embeddingProvider && params.query.trim()) {
    [queryEmbedding] = await params.embeddingProvider.embed(
      [params.query],
      "RETRIEVAL_QUERY",
    );
  }
  if (queryTokens.length === 0 && !queryEmbedding) {
    return {
      status: "abstain",
      action: "escalate",
      reason: "empty_query",
      bestKeywordScore: 0,
      bestVectorSimilarity: null,
      minKeywordScore,
      minVectorSimilarity,
    };
  }

  // Keyword ranking: field-weighted overlap (title/aliases x5, topic x4,
  // content x1) with BM25-style inverse document frequency over this
  // tenant's candidates, so tokens shared by many items (فرع/حي/صالون)
  // count less than discriminating ones (a branch or service name).
  // The unweighted keywordRelevanceScore remains the lexical-path score
  // and the abstention evidence measure.
  const queryTokenSet = new Set(queryTokens);
  const fieldTokens = eligible.map((item) => ({
    title: new Set(tokenize(`${item.title} ${(item.aliases ?? []).join(" ")}`)),
    topic: new Set(tokenize(`${item.topicTitle ?? ""} ${item.topicKey ?? ""}`)),
    content: new Set(tokenize(item.content)),
  }));
  const docFreq = new Map<string, number>();
  for (const fields of fieldTokens) {
    const all = new Set([...fields.title, ...fields.topic, ...fields.content]);
    for (const token of all) {
      if (queryTokenSet.has(token)) {
        docFreq.set(token, (docFreq.get(token) ?? 0) + 1);
      }
    }
  }
  const idf = (token: string) =>
    Math.log(1 + (eligible.length - (docFreq.get(token) ?? 0) + 0.5)
      / ((docFreq.get(token) ?? 0) + 0.5)) + 0.1;
  const keywordScored = eligible
    .map((item, index) => {
      const fields = fieldTokens[index]!;
      let weighted = 0;
      for (const token of queryTokenSet) {
        const w = idf(token);
        if (fields.title.has(token)) weighted += 5 * w;
        if (fields.topic.has(token)) weighted += 4 * w;
        if (fields.content.has(token)) weighted += w;
      }
      return {
        item,
        score: keywordRelevanceScore(item, params.query),
        weighted,
      };
    })
    .sort(
      (a, b) =>
        b.weighted - a.weighted
        || b.score - a.score
        || b.item.updatedAtUtc.getTime() - a.item.updatedAtUtc.getTime(),
    )
    .map(({ item, score }) => ({ item, score }));
  const bestKeywordScore = keywordScored.reduce(
    (max, entry) => Math.max(max, entry.score),
    0,
  );
  const keywordRanking = keywordScored
    .filter((entry) => entry.score > 0)
    .map((entry) => entry.item.knowledgeItemId);

  // Vector ranking (only where a comparable embedding exists).
  const embeddingsById = new Map<string, number[]>();
  for (const item of eligible) {
    if (item.embedding && item.embedding.length > 0) {
      embeddingsById.set(item.knowledgeItemId, item.embedding);
    }
  }
  if (queryEmbedding && params.embedMissingCandidates && params.embeddingProvider) {
    const missing = eligible.filter(
      (item) => !embeddingsById.has(item.knowledgeItemId),
    );
    if (missing.length > 0) {
      const vectors = await params.embeddingProvider.embed(
        missing.map(embeddingInputText),
        "RETRIEVAL_DOCUMENT",
      );
      missing.forEach((item, index) => {
        embeddingsById.set(item.knowledgeItemId, vectors[index]!);
      });
    }
  }

  const similarityById = new Map<string, number>();
  if (queryEmbedding) {
    for (const item of eligible) {
      const embedding = embeddingsById.get(item.knowledgeItemId);
      if (embedding && embedding.length === queryEmbedding.length) {
        similarityById.set(
          item.knowledgeItemId,
          cosineSimilarity(queryEmbedding, embedding),
        );
      }
    }
  }
  const bestVectorSimilarity = similarityById.size > 0
    ? Math.max(...similarityById.values())
    : null;
  const vectorRanking = [...similarityById.entries()]
    .filter(([, similarity]) => similarity >= minVectorSimilarity)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id);

  // Abstention: neither lexical nor vector evidence clears its bar.
  const keywordEvidence = bestKeywordScore >= minKeywordScore;
  const vectorEvidence =
    bestVectorSimilarity !== null && bestVectorSimilarity >= minVectorSimilarity;
  if (!keywordEvidence && !vectorEvidence) {
    return {
      status: "abstain",
      action: "escalate",
      reason: "below_threshold",
      bestKeywordScore,
      bestVectorSimilarity,
      minKeywordScore,
      minVectorSimilarity,
    };
  }

  const fused = fuseRankingsRrf(
    [keywordRanking, vectorRanking],
    params.rrfK ?? RRF_K,
  );
  const byId = new Map(eligible.map((item) => [item.knowledgeItemId, item]));
  const keywordScoreById = new Map(
    keywordScored.map((entry) => [entry.item.knowledgeItemId, entry.score]),
  );
  const keywordRankById = new Map(keywordRanking.map((id, i) => [id, i + 1]));
  const vectorRankById = new Map(vectorRanking.map((id, i) => [id, i + 1]));

  // Sibling exclusion over the full fused pool, then trim: dropping
  // the wrong-branch item backfills from lower-ranked evidence
  // instead of shrinking the context.
  const fusedItems = fused.map(({ id }) => byId.get(id)!);
  const keptIds = new Set(
    filterConflictingTitleSiblings(fusedItems, eligible, params.query)
      .map((item) => item.knowledgeItemId),
  );
  const keptFused = fused.filter(({ id }) => keptIds.has(id));
  const orderedFused = rankingWeightsEnabled(params.ranking)
    ? applyRankingFactors(
        keptFused.map(({ id, rrfScore }) => ({
          item: byId.get(id)!,
          rrfScore,
        })),
        params.ranking!,
        params.now ?? new Date(),
      ).map((hit) => ({
        id: hit.item.knowledgeItemId,
        rrfScore: hit.rrfScore,
      }))
    : keptFused;
  const results = orderedFused
    .slice(0, limit)
    .map(({ id, rrfScore }) => ({
      item: byId.get(id)!,
      rrfScore,
      keywordScore: keywordScoreById.get(id) ?? 0,
      vectorSimilarity: similarityById.get(id) ?? null,
      keywordRank: keywordRankById.get(id) ?? null,
      vectorRank: vectorRankById.get(id) ?? null,
    }));

  return { status: "ok", results, bestKeywordScore, bestVectorSimilarity };
}
