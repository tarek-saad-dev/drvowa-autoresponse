/**
 * Reply-path knowledge selection (Milestone 3 closure).
 *
 * Hybrid search (keyword + stored embeddings, RRF) is wired into the reply
 * path with strict fail-open semantics: missing migration/table, no stored
 * embeddings, no embedding provider/key, or any error falls back to the
 * lexical selector — retrieval problems must never block or break a reply.
 *
 * When hybrid evidence is below the calibrated abstention threshold the
 * selection is EMPTY (mode "hybrid-abstain"), not a fallback dump of the
 * whole knowledge base: weak context invites invented answers, and the
 * golden-set measurement shows abstention is the correct outcome for
 * greetings and questions the knowledge base cannot answer. The caller
 * logs the mode so abstention stays observable.
 *
 * Embeddings self-populate: each selection syncs stored embeddings for the
 * tenant (re-embedding only content-hash changes, deleting orphans) before
 * searching. For the small per-tenant knowledge bases this product serves
 * that is one indexed read plus, only when content changed, one batched
 * embedding call. Failures are swallowed into the lexical fallback.
 */

import type { KnowledgeItem, Message } from "@/types/domain";
import { normalizeUuid } from "@/lib/ids/uuid";
import { filterCurrentlyValidKnowledge } from "@/modules/knowledge/validity";

import {
  createGeminiEmbeddingProvider,
  type EmbeddingProvider,
} from "./embedding-provider";
import {
  searchKnowledgeHybrid,
  type KnowledgeSearchCandidate,
} from "./hybrid-knowledge-search";
import type { RankingWeights } from "./knowledge-ranking";
import {
  listKnowledgeEmbeddings,
  syncKnowledgeEmbeddings,
  type StoredKnowledgeEmbedding,
} from "./knowledge-embedding-repository";
import {
  latestCustomerQuery,
  selectRelevantKnowledge,
} from "./knowledge-retrieval";
import {
  applyRerankOrder,
  createRerankerFromEnv,
  type RerankerProvider,
} from "./reranker";

/**
 * Max hybrid hits handed to the model. Calibrated on the golden set
 * (docs/eval): limit 6 and 8 tie on passes/traps, 6 sends less context.
 */
export const HYBRID_REPLY_LIMIT = 6;
/**
 * Drop hits whose keyword score is below this fraction of the best hit's.
 * Golden-set grid (2026-12-23) showed every gap > 0 loses passes and traps
 * (expected items often score well below the top hit), so the calibrated
 * default is 0 = disabled; the mechanism stays for future recalibration
 * with real embeddings.
 */
export const HYBRID_SCORE_GAP_RATIO = 0;

export function isHybridKnowledgeSearchEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.HYBRID_KNOWLEDGE_SEARCH_ENABLED !== "false";
}

export type KnowledgeSelectionMode =
  | "hybrid"
  | "hybrid-abstain"
  | "lexical-fallback";

export interface KnowledgeSelection {
  items: KnowledgeItem[];
  mode: KnowledgeSelectionMode;
  /** Provider calls this selection spent (context-budget harness). */
  meter: { embeddingCalls: number; embeddingTexts: number; rerankerCalls: number };
  /** Why lexical fallback / abstention happened, for logs. */
  reason?: string;
  bestKeywordScore?: number;
  bestVectorSimilarity?: number | null;
}

export interface KnowledgeSearchDeps {
  loadEmbeddings?: (businessId: string) => Promise<StoredKnowledgeEmbedding[]>;
  syncEmbeddings?: (params: {
    businessId: string;
    items: KnowledgeSearchCandidate[];
    provider: EmbeddingProvider;
  }) => Promise<unknown>;
  createProvider?: () => EmbeddingProvider;
  enabled?: boolean;
  limit?: number;
  scoreGapRatio?: number;
  minKeywordScore?: number;
  minVectorSimilarity?: number;
  /**
   * Reranker (M5): undefined = env-configured (disabled by default —
   * Arabic rerankers can hurt; enable only after local measurement),
   * null = explicitly off, provider = injected (tests/eval).
   */
  /**
   * Ranking factors (recency/importance/MemoryBank) over the hybrid
   * pool. Default off: measurement kept them opt-in until importance
   * / access data sources exist (docs/eval/harden-eval-ranking).
   */
  ranking?: RankingWeights;
  reranker?: RerankerProvider | null;
  /** Hybrid pool size fed to the reranker before trimming to limit. */
  rerankPoolSize?: number;
}

function defaultProvider(): EmbeddingProvider {
  return createGeminiEmbeddingProvider();
}

export async function selectKnowledgeForReply(params: {
  businessId: string;
  items: KnowledgeItem[];
  recentMessages: Array<
    Pick<Message, "direction" | "textContent" | "createdAtUtc">
  >;
  maxChars?: number;
  now?: Date;
  deps?: KnowledgeSearchDeps;
}): Promise<KnowledgeSelection> {
  const deps = params.deps ?? {};
  // Tenant isolation is enforced here, not trusted from the caller: the
  // lexical selector has no tenant concept, and identical knowledge-item
  // ids across tenants must never resolve to the foreign row. Every path
  // below (lexical fallback, hybrid candidates, embedding attach, hit
  // resolution) works on this tenant's items only.
  const tenantItems = params.items.filter(
    (item) => normalizeUuid(item.businessId) === normalizeUuid(params.businessId),
  );
  const meter = { embeddingCalls: 0, embeddingTexts: 0, rerankerCalls: 0 };
  const lexical = (reason: string): KnowledgeSelection => ({
    items: selectRelevantKnowledge({
      items: tenantItems,
      recentMessages: params.recentMessages,
      maxChars: params.maxChars,
      now: params.now,
      businessId: params.businessId,
    }),
    mode: "lexical-fallback",
    reason,
    meter: { ...meter },
  });

  if (deps.enabled === false || !isHybridKnowledgeSearchEnabled()) {
    return lexical("disabled");
  }

  // M2 hard rule first: expired/superseded/archived items never reach
  // ranking in either path (the lexical selector filters again itself).
  const validItems = filterCurrentlyValidKnowledge(
    tenantItems,
    params.now ?? new Date(),
  );
  if (validItems.length === 0) {
    return { items: [], mode: "hybrid-abstain", reason: "no_valid_knowledge", meter: { ...meter } };
  }

  const query = latestCustomerQuery(params.recentMessages);
  if (!query.trim()) return lexical("empty_query");

  let rawProvider: EmbeddingProvider;
  try {
    rawProvider = (deps.createProvider ?? defaultProvider)();
  } catch {
    return lexical("no_embedding_provider");
  }
  // Count every embedding call/text this reply spends (sync + query) so
  // the per-reply call budget is measured, not assumed.
  const provider: EmbeddingProvider = {
    model: rawProvider.model,
    dimensions: rawProvider.dimensions,
    async embed(texts, taskType) {
      meter.embeddingCalls += 1;
      meter.embeddingTexts += texts.length;
      return rawProvider.embed(texts, taskType);
    },
  };

  const candidates: KnowledgeSearchCandidate[] = validItems.map((item) => ({
    knowledgeItemId: item.knowledgeItemId,
    businessId: item.businessId,
    category: item.category,
    title: item.title,
    content: item.content,
    topicKey: item.topicKey,
    topicTitle: item.topicTitle,
    isActive: item.isActive,
    updatedAtUtc: item.updatedAtUtc,
    aliases: item.aliases,
    importance: item.importance,
    accessCount: item.accessCount,
    lastAccessedAtUtc: item.lastAccessedAtUtc,
  }));

  let stored: StoredKnowledgeEmbedding[];
  try {
    // Self-populate / refresh (hash-gated), then read what is stored.
    await (deps.syncEmbeddings
      ?? ((p) => syncKnowledgeEmbeddings(p)))({
      businessId: params.businessId,
      items: candidates,
      provider,
    });
    stored = await (deps.loadEmbeddings ?? listKnowledgeEmbeddings)(
      params.businessId,
    );
  } catch {
    // Missing table (migration 119 not applied), DB error, provider error:
    // all fail open to lexical retrieval.
    return lexical("embedding_store_unavailable");
  }
  if (stored.length === 0) return lexical("no_stored_embeddings");

  // A stored embedding from another tenant (same item id) must never
  // attach to this tenant's candidate or influence its ranking.
  const embeddingById = new Map(
    stored
      .filter(
        (row) =>
          normalizeUuid(row.businessId) === normalizeUuid(params.businessId),
      )
      .map((row) => [normalizeUuid(row.knowledgeItemId), row]),
  );
  for (const candidate of candidates) {
    const row = embeddingById.get(normalizeUuid(candidate.knowledgeItemId));
    if (row) {
      candidate.embedding = row.embedding;
      candidate.contentHash = row.contentHash;
    }
  }

  const reranker =
    deps.reranker === undefined ? createRerankerFromEnv() : deps.reranker;
  const replyLimit = deps.limit ?? HYBRID_REPLY_LIMIT;
  let result;
  try {
    result = await searchKnowledgeHybrid({
      businessId: params.businessId,
      query,
      candidates,
      embeddingProvider: provider,
      limit: reranker
        ? Math.max(replyLimit, deps.rerankPoolSize ?? 12)
        : replyLimit,
      minKeywordScore: deps.minKeywordScore,
      minVectorSimilarity: deps.minVectorSimilarity,
      ranking: deps.ranking,
      now: params.now,
    });
  } catch {
    return lexical("hybrid_search_failed");
  }

  if (result.status === "abstain") {
    return {
      items: [],
      mode: "hybrid-abstain",
      reason: result.reason,
      bestKeywordScore: result.bestKeywordScore,
      bestVectorSimilarity: result.bestVectorSimilarity,
      meter: { ...meter },
    };
  }

  // Rerank the abstention-checked pool, then trim to the reply limit.
  // Fail-open: any reranker error keeps the hybrid order. The reranker
  // can only reorder evidence that already cleared abstention.
  let hits = result.results;
  if (reranker && hits.length > 1) {
    try {
      meter.rerankerCalls += 1;
      const scores = await reranker.rerank(
        query,
        hits.map((hit) => ({
          id: hit.item.knowledgeItemId,
          title: hit.item.title,
          text: hit.item.content,
        })),
      );
      const order = applyRerankOrder(
        hits.map((hit) => hit.item.knowledgeItemId),
        scores,
      );
      const rankById = new Map(order.map((id, index) => [id, index]));
      hits = [...hits].sort(
        (a, b) =>
          (rankById.get(a.item.knowledgeItemId) ?? 0)
          - (rankById.get(b.item.knowledgeItemId) ?? 0),
      );
    } catch {
      // Keep hybrid order.
    }
  }
  hits = hits.slice(0, replyLimit);

  const gapRatio = deps.scoreGapRatio ?? HYBRID_SCORE_GAP_RATIO;
  const byId = new Map(validItems.map((item) => [item.knowledgeItemId, item]));
  const maxChars = params.maxChars ?? 12_000;
  const selected: KnowledgeItem[] = [];
  let used = 0;
  for (const hit of hits) {
    if (
      gapRatio > 0
      && result.bestKeywordScore > 0
      && hit.keywordScore < gapRatio * result.bestKeywordScore
      && (hit.vectorSimilarity === null
        || hit.vectorSimilarity < (deps.minVectorSimilarity ?? 0))
    ) {
      continue;
    }
    const item = byId.get(hit.item.knowledgeItemId);
    if (!item) continue;
    const cost =
      item.title.length + item.content.length + (item.topicTitle?.length ?? 0) + 16;
    if (selected.length > 0 && used + cost > maxChars) continue;
    selected.push(item);
    used += cost;
  }

  return {
    items: selected,
    mode: "hybrid",
    bestKeywordScore: result.bestKeywordScore,
    bestVectorSimilarity: result.bestVectorSimilarity,
    meter: { ...meter },
  };
}
