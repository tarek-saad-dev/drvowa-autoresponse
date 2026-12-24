/**
 * Gemini-backed customer-fact extractor. Same model resolution, timeout
 * discipline, and cost metering as the reply provider and the M1
 * summarizer; failures throw and the fact service falls back to the
 * deterministic extractor. Model output is never trusted directly: it is
 * parsed into ops and re-validated (allowlist + sensitive screening +
 * confidence floor) in customer-facts.ts before anything is stored.
 */

import { GoogleGenAI } from "@google/genai";
import { providerHttpStatus, recordAiProviderCall } from "@/modules/ai-cost/recorder";

import {
  buildFactExtractionPrompt,
  parseExtractionOpsText,
  type CustomerFactExtractor,
  type ExtractionOp,
  type FactExtractionInput,
} from "./customer-facts";
import { AiProviderError, resolveGeminiModel } from "./gemini-provider";

export const GEMINI_FACT_EXTRACTOR_TIMEOUT_MS = 8_000;

function extractResponseText(response: {
  text?: string | (() => string);
}): string {
  if (typeof response.text === "function") {
    return response.text() || "";
  }
  return response.text || "";
}

export function createGeminiCustomerFactExtractor(options?: {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  businessId?: string;
}): CustomerFactExtractor {
  const apiKey = options?.apiKey ?? process.env.GEMINI_API_KEY?.trim();
  const model = resolveGeminiModel({ model: options?.model });
  const timeoutMs = options?.timeoutMs ?? GEMINI_FACT_EXTRACTOR_TIMEOUT_MS;

  if (!apiKey) {
    throw new AiProviderError(
      "GEMINI_API_KEY is not configured",
      "GEMINI_NOT_CONFIGURED",
    );
  }

  const client = new GoogleGenAI({ apiKey });

  return {
    async extract(input: FactExtractionInput): Promise<ExtractionOp[]> {
      const started = Date.now();
      const { systemInstruction, contents } = buildFactExtractionPrompt(input);
      const abortController = new AbortController();
      const timer = setTimeout(() => abortController.abort(), timeoutMs);
      let providerReturned = false;
      try {
        const response = await client.models.generateContent({
          model,
          contents,
          config: {
            systemInstruction,
            abortSignal: abortController.signal,
          },
        });
        providerReturned = true;
        await recordAiProviderCall({
          purpose: "CUSTOMER_FACT_EXTRACT",
          model,
          businessId: options?.businessId ?? input.businessId ?? null,
          startedAtMs: started,
          response,
        });
        const raw = extractResponseText(response);
        if (!raw.trim()) {
          throw new AiProviderError("Empty Gemini fact extraction", "GEMINI_EMPTY");
        }
        return parseExtractionOpsText(raw).ops;
      } catch (error) {
        if (!providerReturned) {
          await recordAiProviderCall({
            purpose: "CUSTOMER_FACT_EXTRACT",
            model,
            businessId: options?.businessId ?? input.businessId ?? null,
            startedAtMs: started,
            error,
          });
        }
        if (error instanceof AiProviderError) throw error;
        if (providerHttpStatus(error) === 429) {
          throw new AiProviderError("Gemini quota exceeded", "GEMINI_RATE_LIMITED");
        }
        if (abortController.signal.aborted) {
          throw new AiProviderError("Gemini fact extraction timed out", "GEMINI_TIMEOUT");
        }
        throw new AiProviderError(
          "Gemini fact extraction failed",
          "GEMINI_FAILED",
        );
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
