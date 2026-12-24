import { GoogleGenAI } from "@google/genai";

import { hashInput, tokenize } from "@/modules/knowledge-ai/normalize";

/**
 * Embedding providers for hybrid knowledge search (Milestone 3).
 *
 * The search layer depends only on the EmbeddingProvider interface, so tests
 * inject the deterministic fake and production injects Gemini. No provider
 * is constructed implicitly: callers decide, and a missing API key fails
 * loudly at construction instead of silently degrading retrieval.
 */

export type EmbeddingTaskType = "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT";

export interface EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  embed(texts: string[], taskType: EmbeddingTaskType): Promise<number[][]>;
}

export class EmbeddingProviderError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "EmbeddingProviderError";
    this.code = code;
  }
}

/** Multilingual (incl. Arabic) Gemini embedding model. Overridable via env. */
export const DEFAULT_GEMINI_EMBEDDING_MODEL = "gemini-embedding-001";
/**
 * Default output size. The milestone plan calls for measuring 768 vs 1536 on
 * the golden set before locking this in; it stays configurable until then.
 */
export const DEFAULT_EMBEDDING_DIMENSIONS = 768;
export const DEFAULT_EMBEDDING_TIMEOUT_MS = 15_000;

export function l2Normalize(vector: number[]): number[] {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (norm === 0) return vector.map(() => 0);
  return vector.map((value) => value / norm);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!Array.isArray(a) || !Array.isArray(b)) return 0;
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  if (normA === 0 || normB === 0) return 0;
  const similarity = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Number.isFinite(similarity) ? similarity : 0;
}

/** Structural subset of the @google/genai client, injectable for tests. */
export interface GeminiEmbeddingClient {
  models: {
    embedContent(params: {
      model: string;
      contents: string[];
      config: {
        taskType: string;
        outputDimensionality: number;
        abortSignal?: AbortSignal;
      };
    }): Promise<{ embeddings?: Array<{ values?: number[] }> }>;
  };
}

export function createGeminiEmbeddingProvider(options?: {
  apiKey?: string;
  model?: string;
  dimensions?: number;
  timeoutMs?: number;
  /** Test seam: inject a fake client; no network or key is then required. */
  client?: GeminiEmbeddingClient;
}): EmbeddingProvider {
  const model = options?.model?.trim()
    || process.env.GEMINI_EMBEDDING_MODEL?.trim()
    || DEFAULT_GEMINI_EMBEDDING_MODEL;
  const dimensions = options?.dimensions ?? DEFAULT_EMBEDDING_DIMENSIONS;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_EMBEDDING_TIMEOUT_MS;

  let client = options?.client;
  if (!client) {
    const apiKey = options?.apiKey ?? process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      throw new EmbeddingProviderError(
        "GEMINI_API_KEY is not configured",
        "GEMINI_NOT_CONFIGURED",
      );
    }
    client = new GoogleGenAI({ apiKey }) as unknown as GeminiEmbeddingClient;
  }

  return {
    model,
    dimensions,
    async embed(texts, taskType) {
      if (texts.length === 0) return [];
      const abortController = new AbortController();
      const timer = setTimeout(() => abortController.abort(), timeoutMs);
      try {
        const response = await client.models.embedContent({
          model,
          contents: texts,
          config: {
            taskType,
            outputDimensionality: dimensions,
            abortSignal: abortController.signal,
          },
        });
        const embeddings = response.embeddings ?? [];
        if (embeddings.length !== texts.length) {
          throw new EmbeddingProviderError(
            `Gemini returned ${embeddings.length} embeddings for ${texts.length} texts`,
            "GEMINI_EMBEDDING_COUNT_MISMATCH",
          );
        }
        return embeddings.map((embedding, index) => {
          const values = embedding.values ?? [];
          // Corrupt provider payload (NaN/Infinity/non-numeric) must fail
          // typed here so hybrid search falls back to lexical, instead of
          // poisoning cosine scores with NaN downstream.
          if (
            !Array.isArray(values)
            || values.some(
              (value) => typeof value !== "number" || !Number.isFinite(value),
            )
          ) {
            throw new EmbeddingProviderError(
              `Gemini returned a corrupt embedding at index ${index}`,
              "GEMINI_EMBEDDING_CORRUPT",
            );
          }
          if (values.length === 0) {
            throw new EmbeddingProviderError(
              `Gemini returned an empty embedding at index ${index}`,
              "GEMINI_EMBEDDING_EMPTY",
            );
          }
          // Truncated-dimension Gemini vectors are not pre-normalized.
          return l2Normalize(values);
        });
      } catch (error) {
        if (error instanceof EmbeddingProviderError) throw error;
        if (abortController.signal.aborted) {
          throw new EmbeddingProviderError("Gemini embedding timed out", "GEMINI_TIMEOUT");
        }
        throw new EmbeddingProviderError("Gemini embedding failed", "GEMINI_FAILED");
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/**
 * Deterministic fake for tests and local development ONLY.
 *
 * Bag-of-tokens hashing over the same normalized token space as keyword
 * search, so texts sharing vocabulary get high cosine similarity and the
 * hybrid ranking/abstention logic can be exercised end to end with no key
 * and no network. It has no real semantic understanding — never use it to
 * judge retrieval quality.
 */
export function createDeterministicFakeEmbeddingProvider(options?: {
  dimensions?: number;
}): EmbeddingProvider {
  const dimensions = options?.dimensions ?? 64;
  return {
    model: "deterministic-fake-embedding",
    dimensions,
    async embed(texts) {
      return texts.map((text) => {
        const vector = new Array<number>(dimensions).fill(0);
        for (const token of tokenize(text)) {
          const hash = hashInput(token);
          const bucket = Number.parseInt(hash.slice(0, 8), 16) % dimensions;
          const sign = Number.parseInt(hash.slice(8, 10), 16) % 2 === 0 ? 1 : -1;
          vector[bucket] = (vector[bucket] ?? 0) + sign;
        }
        return l2Normalize(vector);
      });
    },
  };
}
