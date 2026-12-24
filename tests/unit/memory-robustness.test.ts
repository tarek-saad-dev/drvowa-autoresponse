import { describe, expect, it, vi } from "vitest";

import {
  deterministicSummarize,
  extractSlotsFromMessages,
  formatConversationMemoryBlock,
  sanitizeSummaryText,
  type MemoryMessage,
} from "@/modules/ai/conversation-memory";
import { createConversationMemoryPort } from "@/modules/ai/conversation-memory-service";
import {
  deterministicExtractFactOps,
  formatCustomerFactsBlock,
  type CustomerFact,
} from "@/modules/ai/customer-facts";
import { createCustomerFactPort } from "@/modules/ai/customer-fact-service";
import {
  cosineSimilarity,
  createGeminiEmbeddingProvider,
  EmbeddingProviderError,
} from "@/modules/ai/embedding-provider";
import { createKeyedLease } from "@/modules/ai/keyed-lease";
import { selectKnowledgeForReply } from "@/modules/ai/knowledge-search-service";
import type { KnowledgeItem } from "@/types/domain";

const NOW = new Date("2026-12-23T12:00:00.000Z");

function fact(partial: Partial<CustomerFact>): CustomerFact {
  return {
    id: "f1",
    businessId: "b1",
    contactId: "c1",
    factType: "PREFERRED_BRANCH",
    value: "جليم",
    source: "CONVERSATION",
    sourceConversationId: null,
    confidence: 0.9,
    validFromUtc: NOW,
    validToUtc: null,
    supersededById: null,
    createdAtUtc: NOW,
    ...partial,
  };
}

const knowledgeItem = (id: string, title: string, content: string): KnowledgeItem => ({
  knowledgeItemId: id,
  knowledgeBaseId: "kb1",
  businessId: "b1",
  category: "SERVICE",
  title,
  content,
  topicKey: null,
  topicTitle: null,
  isActive: true,
  createdAtUtc: NOW,
  updatedAtUtc: NOW,
});

describe("embedding provider failure is fail-open to lexical", () => {
  const items = [knowledgeItem("k1", "أسعار الحلاقة", "قص الشعر متاح كل يوم")];
  const recent = [{ direction: "INBOUND" as const, textContent: "أسعار الحلاقة ايه؟", createdAtUtc: NOW }];

  it("provider throws on embed -> lexical fallback, meter still counts", async () => {
    const selection = await selectKnowledgeForReply({
      businessId: "b1",
      items,
      recentMessages: recent,
      deps: {
        createProvider: () => ({
          model: "broken",
          dimensions: 4,
          embed: async () => { throw new Error("provider down"); },
        }),
        syncEmbeddings: async () => undefined,
        loadEmbeddings: async () => [{
          knowledgeItemId: "k1",
          businessId: "b1",
          embedding: [1, 0, 0, 0],
          contentHash: "h",
          model: "broken",
          dimensions: 4,
        }] as never,
        reranker: null,
      },
    });
    expect(selection.mode).toBe("lexical-fallback");
    expect(selection.meter.embeddingCalls).toBeGreaterThanOrEqual(1);
  });

  it("corrupt embedding payload (NaN) fails typed, cosine never NaN", async () => {
    const provider = createGeminiEmbeddingProvider({
      client: {
        models: {
          embedContent: async () => ({
            embeddings: [{ values: [0.1, Number.NaN, 0.2] }],
          }),
        },
      },
    });
    await expect(provider.embed(["نص"], "RETRIEVAL_QUERY")).rejects.toMatchObject({
      name: "EmbeddingProviderError",
      code: "GEMINI_EMBEDDING_CORRUPT",
    });
    expect(cosineSimilarity([Number.NaN], [1])).toBe(0);
    expect(new EmbeddingProviderError("x", "Y").code).toBe("Y");
  });

  it("missing provider key -> lexical fallback, zero embedding calls", async () => {
    const selection = await selectKnowledgeForReply({
      businessId: "b1",
      items,
      recentMessages: recent,
      deps: {
        createProvider: () => { throw new Error("no key"); },
        reranker: null,
      },
    });
    expect(selection.mode).toBe("lexical-fallback");
    expect(selection.reason).toBe("no_embedding_provider");
    expect(selection.meter.embeddingCalls).toBe(0);
  });
});

describe("corrupt stored memory never breaks injection", () => {
  it("corrupt facts are filtered; the good fact still injects", () => {
    const block = formatCustomerFactsBlock(
      [
        fact({ id: "bad-value", value: null as never }),
        fact({ id: "bad-conf", confidence: Number.NaN }),
        fact({ id: "bad-date", validFromUtc: new Date("junk") }),
        fact({ id: "bad-type", factType: "SECRET" as never }),
        fact({ id: "good", value: "سموحة" }),
      ],
      NOW,
    );
    expect(block).toContain("سموحة");
  });

  it("all-corrupt facts inject nothing (null), no throw", () => {
    expect(
      formatCustomerFactsBlock([fact({ value: undefined as never })], NOW),
    ).toBeNull();
    expect(formatCustomerFactsBlock(null as never, NOW)).toBeNull();
  });

  it("corrupt summary/slots degrade to a safe bounded block", () => {
    expect(sanitizeSummaryText(null as never)).toContain("طلب العميل");
    const block = formatConversationMemoryBlock({
      summaryText: 42 as never,
      slots: { branch: 7 as never, service: "قص شعر" },
    });
    expect(block).toContain("قص شعر");
    expect(block.length).toBeLessThanOrEqual(1_400);
  });
});

describe("huge / empty messages are bounded", () => {
  const huge = "عاوز قص شعر ".repeat(20_000); // ~260k chars
  const messages: MemoryMessage[] = [
    { direction: "INBOUND", textContent: huge },
    { direction: "INBOUND", textContent: "" },
    { direction: "INBOUND", textContent: null },
    { direction: "OUTBOUND", textContent: "تمام" },
  ];

  it("deterministic extraction/summary/slots complete on giant input", () => {
    expect(() => deterministicExtractFactOps({ messages, activeFacts: [] })).not.toThrow();
    const summary = deterministicSummarize({ previousSummary: null, messages });
    expect(summary.length).toBeLessThan(2_000);
    expect(() => extractSlotsFromMessages(messages)).not.toThrow();
    expect(deterministicExtractFactOps({ messages: [], activeFacts: [] })).toEqual([]);
  });
});

describe("model + fallback failure is fail-open at the ports", () => {
  it("extractor and fallback both throw -> failed_open, watermark untouched", async () => {
    const setWatermark = vi.fn(async () => undefined);
    const port = createCustomerFactPort({
      listActiveFacts: async () => [],
      applyPlan: async () => ({ insertedIds: [], supersededIds: [], invalidatedIds: [] }),
      countMessages: async () => 10,
      listMessagesRange: async () =>
        Array.from({ length: 10 }, () => ({ direction: "INBOUND" as const, textContent: "مرحبا" })),
      getWatermark: async () => 0,
      setWatermark,
      extractor: { extract: async () => { throw new Error("model down"); } },
      fallbackExtractor: { extract: async () => { throw new Error("fallback down"); } },
    });
    const result = await port.extractAfterConversationClose({
      businessId: "b1",
      contactId: "c1",
      conversationId: "conv1",
      force: true,
    });
    expect(result.status).toBe("failed_open");
    expect(setWatermark).not.toHaveBeenCalled();
  });

  it("summarizer and fallback both throw -> failed_open, nothing stored", async () => {
    const upsertMemory = vi.fn(async () => undefined);
    const port = createConversationMemoryPort({
      getMemory: async () => null,
      upsertMemory,
      countMessages: async () => 40,
      listMessagesRange: async () =>
        Array.from({ length: 10 }, () => ({ direction: "INBOUND" as const, textContent: "مرحبا" })),
      summarizer: { summarize: async () => { throw new Error("model down"); } },
      fallbackSummarizer: { summarize: async () => { throw new Error("fallback down"); } },
    });
    const result = await port.refreshIfDue({
      businessId: "b1",
      conversationId: "conv1",
      historyWindowMessages: 16,
    });
    expect(result.status).toBe("failed_open");
    expect(upsertMemory).not.toHaveBeenCalled();
  });

  it("corrupt stored memory loads as null (reply proceeds without memory)", async () => {
    const port = createConversationMemoryPort({
      getMemory: async () => ({ summaryText: null, slots: "junk", summarizedMessageCount: 5 }) as never,
      upsertMemory: async () => undefined,
      countMessages: async () => 0,
      listMessagesRange: async () => [],
      summarizer: { summarize: async () => "" },
    });
    await expect(
      port.loadForReply({ businessId: "b1", conversationId: "conv1", recentMessages: [] }),
    ).resolves.toBeNull();
  });
});

describe("same-customer extraction concurrency", () => {
  it("second concurrent extraction skips as in_progress; model paid once", async () => {
    let releaseExtractor!: () => void;
    const gate = new Promise<void>((resolve) => { releaseExtractor = resolve; });
    const extract = vi.fn(async () => {
      await gate;
      return [];
    });
    const port = createCustomerFactPort({
      listActiveFacts: async () => [],
      applyPlan: async () => ({ insertedIds: [], supersededIds: [], invalidatedIds: [] }),
      countMessages: async () => 10,
      listMessagesRange: async () =>
        Array.from({ length: 10 }, () => ({ direction: "INBOUND" as const, textContent: "مرحبا" })),
      getWatermark: async () => 0,
      setWatermark: async () => undefined,
      extractor: { extract },
    });
    const params = { businessId: "b1", contactId: "c1", conversationId: "conv1", force: true };
    const first = port.extractAfterConversationClose(params);
    const second = await port.extractAfterConversationClose(params);
    expect(second.status).toBe("in_progress");
    releaseExtractor();
    await expect(first).resolves.toMatchObject({ status: "extracted" });
    expect(extract).toHaveBeenCalledTimes(1);
    // A different customer is never blocked by this customer's lease.
    const other = port.extractAfterConversationClose({ ...params, contactId: "c2" });
    await expect(other).resolves.toMatchObject({ status: "extracted" });
  });

  it("keyed lease expires so a hung holder cannot wedge a customer", () => {
    let clock = 0;
    const lease = createKeyedLease({ ttlMs: 1_000, now: () => clock });
    expect(lease.tryAcquire("k")).toBe(true);
    expect(lease.tryAcquire("k")).toBe(false);
    clock = 1_001;
    expect(lease.tryAcquire("k")).toBe(true);
    lease.release("k");
    expect(lease.isHeld("k")).toBe(false);
  });
});
