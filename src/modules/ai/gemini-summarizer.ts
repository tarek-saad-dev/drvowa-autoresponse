/**
 * Gemini-backed conversation summarizer. Same model resolution, timeout
 * discipline, and cost metering as the reply provider; failures throw and
 * the memory service falls back to the deterministic extractive summarizer.
 */

import { GoogleGenAI } from "@google/genai";
import { providerHttpStatus, recordAiProviderCall } from "@/modules/ai-cost/recorder";

import {
  buildSummarizerPrompt,
  type ConversationSummarizer,
  type SummarizeInput,
} from "./conversation-memory";
import { AiProviderError, resolveGeminiModel } from "./gemini-provider";

export const GEMINI_SUMMARIZER_TIMEOUT_MS = 8_000;

function extractResponseText(response: {
  text?: string | (() => string);
}): string {
  if (typeof response.text === "function") {
    return response.text() || "";
  }
  return response.text || "";
}

export function createGeminiConversationSummarizer(options?: {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  businessId?: string;
}): ConversationSummarizer {
  const apiKey = options?.apiKey ?? process.env.GEMINI_API_KEY?.trim();
  const model = resolveGeminiModel({ model: options?.model });
  const timeoutMs = options?.timeoutMs ?? GEMINI_SUMMARIZER_TIMEOUT_MS;

  if (!apiKey) {
    throw new AiProviderError(
      "GEMINI_API_KEY is not configured",
      "GEMINI_NOT_CONFIGURED",
    );
  }

  const client = new GoogleGenAI({ apiKey });

  return {
    async summarize(input: SummarizeInput): Promise<string> {
      const started = Date.now();
      const { systemInstruction, contents } = buildSummarizerPrompt(input);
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
          purpose: "CONVERSATION_SUMMARY",
          model,
          businessId: options?.businessId ?? null,
          startedAtMs: started,
          response,
        });
        const raw = extractResponseText(response);
        if (!raw.trim()) {
          throw new AiProviderError("Empty Gemini summary", "GEMINI_EMPTY");
        }
        return raw;
      } catch (error) {
        if (!providerReturned) {
          await recordAiProviderCall({
            purpose: "CONVERSATION_SUMMARY",
            model,
            businessId: options?.businessId ?? null,
            startedAtMs: started,
            error,
          });
        }
        if (error instanceof AiProviderError) throw error;
        if (providerHttpStatus(error) === 429) {
          throw new AiProviderError("Gemini quota exceeded", "GEMINI_RATE_LIMITED");
        }
        if (abortController.signal.aborted) {
          throw new AiProviderError("Gemini summarizer timed out", "GEMINI_TIMEOUT");
        }
        throw new AiProviderError(
          "Gemini summarization failed",
          "GEMINI_FAILED",
        );
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
