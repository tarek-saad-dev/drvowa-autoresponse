/**
 * Milestone 5 — reranker behind an injectable interface.
 *
 * Research warning (2026-12-23): an Arabic cross-encoder reranker
 * REDUCED Recall@5/MRR in a frozen Arabic benchmark — so the reranker
 * is DISABLED by default and may only be enabled when local golden-set
 * measurement proves improvement (see docs/eval final measurement).
 * It only reorders/trims an already-abstention-checked hybrid pool;
 * it can never resurrect an abstained selection or invent evidence.
 *
 * Providers: a deterministic fake (tests + golden measurement) and an
 * optional generic HTTP connector (bge-reranker-v2-m3 / Cohere-style
 * JSON: POST {model, query, documents[]} -> {results:[{index,score}]}),
 * enabled only via env RERANKER_ENABLED=true + RERANKER_ENDPOINT.
 */

import { tokenize } from "@/modules/knowledge-ai/normalize";

import { meaningfulQueryTokens } from "./knowledge-retrieval";

export interface RerankDocument {
  id: string;
  title: string;
  text: string;
}

export interface RerankScore {
  id: string;
  score: number;
}

export interface RerankerProvider {
  readonly model: string;
  rerank(query: string, documents: RerankDocument[]): Promise<RerankScore[]>;
}

export class RerankerError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "RerankerError";
    this.code = code;
  }
}

/**
 * Deterministic fake cross-encoder for tests/measurement ONLY: query
 * token coverage weighted by field (title x3, text x1) plus an exact
 * phrase bonus, over the same normalized/stemmed token space as search.
 * It has no semantic understanding — golden numbers with it measure
 * mechanics, not a real cross-encoder.
 */
export function createDeterministicFakeReranker(): RerankerProvider {
  return {
    model: "deterministic-fake-reranker",
    async rerank(query, documents) {
      const queryTokens = [...new Set(meaningfulQueryTokens(query))];
      return documents.map((document) => {
        const titleTokens = new Set(tokenize(document.title));
        const textTokens = new Set(tokenize(document.text));
        let score = 0;
        for (const token of queryTokens) {
          if (titleTokens.has(token)) score += 3;
          if (textTokens.has(token)) score += 1;
        }
        const coverage =
          queryTokens.length === 0
            ? 0
            : queryTokens.filter(
                (token) => titleTokens.has(token) || textTokens.has(token),
              ).length / queryTokens.length;
        return { id: document.id, score: score + coverage * 2 };
      });
    },
  };
}

export interface HttpRerankerOptions {
  endpoint: string;
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  /** Test seam; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * Optional connector for a hosted/self-hosted cross-encoder. Sends the
 * query + candidate texts to the configured endpoint only — enabling it
 * is an explicit operator decision (env), never a default.
 */
export function createHttpRerankerProvider(
  options: HttpRerankerOptions,
): RerankerProvider {
  const model = options.model?.trim() || "bge-reranker-v2-m3";
  const timeoutMs = options.timeoutMs ?? 10_000;
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    model,
    async rerank(query, documents) {
      if (documents.length === 0) return [];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(options.endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(options.apiKey
              ? { authorization: `Bearer ${options.apiKey}` }
              : {}),
          },
          body: JSON.stringify({
            model,
            query,
            documents: documents.map((d) => `${d.title}\n${d.text}`),
          }),
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new RerankerError(
            `Reranker endpoint returned ${response.status}`,
            "RERANKER_HTTP_ERROR",
          );
        }
        const payload = (await response.json()) as {
          results?: Array<{ index?: number; score?: number; relevance_score?: number }>;
        };
        if (!Array.isArray(payload.results)) {
          throw new RerankerError(
            "Reranker response has no results array",
            "RERANKER_BAD_RESPONSE",
          );
        }
        const scores: RerankScore[] = [];
        for (const result of payload.results) {
          const document =
            typeof result.index === "number"
              ? documents[result.index]
              : undefined;
          const score = result.score ?? result.relevance_score;
          if (document && typeof score === "number" && Number.isFinite(score)) {
            scores.push({ id: document.id, score });
          }
        }
        if (scores.length === 0) {
          throw new RerankerError(
            "Reranker returned no usable scores",
            "RERANKER_BAD_RESPONSE",
          );
        }
        return scores;
      } catch (error) {
        if (error instanceof RerankerError) throw error;
        if (controller.signal.aborted) {
          throw new RerankerError("Reranker timed out", "RERANKER_TIMEOUT");
        }
        throw new RerankerError("Reranker request failed", "RERANKER_FAILED");
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/**
 * Production reranker from env, or null (disabled). Default OFF per the
 * Arabic-reranker research warning; enabling requires BOTH
 * RERANKER_ENABLED=true and RERANKER_ENDPOINT, after local measurement.
 */
export function createRerankerFromEnv(
  env: Record<string, string | undefined> = process.env,
): RerankerProvider | null {
  if (env.RERANKER_ENABLED !== "true") return null;
  const endpoint = env.RERANKER_ENDPOINT?.trim();
  if (!endpoint) return null;
  return createHttpRerankerProvider({
    endpoint,
    apiKey: env.RERANKER_API_KEY?.trim() || undefined,
    model: env.RERANKER_MODEL?.trim() || undefined,
  });
}

/**
 * Apply reranker scores to an ordered id list: scored ids first by
 * score desc (ties keep original order), unscored ids keep their
 * relative order after. Pure and deterministic.
 */
export function applyRerankOrder(
  orderedIds: string[],
  scores: RerankScore[],
): string[] {
  const scoreById = new Map(scores.map((entry) => [entry.id, entry.score]));
  return [...orderedIds].sort((a, b) => {
    const scoreA = scoreById.get(a);
    const scoreB = scoreById.get(b);
    if (scoreA === undefined && scoreB === undefined) return 0;
    if (scoreA === undefined) return 1;
    if (scoreB === undefined) return -1;
    return scoreB - scoreA;
  });
}
