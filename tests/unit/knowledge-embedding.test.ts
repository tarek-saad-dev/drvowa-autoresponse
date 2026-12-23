import { describe, expect, it, vi } from "vitest";

import { createDeterministicFakeEmbeddingProvider } from "@/modules/ai/embedding-provider";
import type { KnowledgeSearchCandidate } from "@/modules/ai/hybrid-knowledge-search";
import {
  deleteKnowledgeEmbeddings,
  listKnowledgeEmbeddings,
  syncKnowledgeEmbeddings,
  upsertKnowledgeEmbeddings,
  type EmbeddingDbDeps,
} from "@/modules/ai/knowledge-embedding-repository";
import { selectKnowledgeForReply } from "@/modules/ai/knowledge-search-service";
import { normalizeForSearch, stemArabicLight } from "@/modules/knowledge-ai/normalize";
import type { KnowledgeItem } from "@/types/domain";

const BIZ = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";
const ITEM1 = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const ITEM2 = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

function candidate(
  id: string,
  title: string,
  content: string,
  businessId = BIZ,
): KnowledgeSearchCandidate {
  return {
    knowledgeItemId: id,
    businessId,
    category: "SERVICE",
    title,
    content,
    topicKey: null,
    topicTitle: null,
    isActive: true,
    updatedAtUtc: new Date("2026-12-23T00:00:00Z"),
  };
}

function fakeDb(rows: Record<string, unknown>[] = []) {
  const statements: { text: string; inputs: { name: string; value: unknown }[] }[] = [];
  const deps: EmbeddingDbDeps = {
    query: vi.fn(async (text: string, inputs = []) => {
      statements.push({ text, inputs: inputs as { name: string; value: unknown }[] });
      if (text.trimStart().startsWith("SELECT")) {
        return { recordset: rows as never[], rowsAffected: [rows.length] };
      }
      return { recordset: [], rowsAffected: [1] };
    }) as EmbeddingDbDeps["query"],
  };
  return { deps, statements };
}

describe("knowledge embedding repository (tenant-filtered)", () => {
  it("lists only the tenant's embeddings and skips corrupt rows", async () => {
    const { deps, statements } = fakeDb([
      {
        BusinessID: BIZ.toUpperCase(),
        KnowledgeItemID: ITEM1.toUpperCase(),
        EmbeddingModel: "fake",
        Dimensions: 3,
        ContentHash: "abc",
        EmbeddingJson: "[0.1,0.2,0.3]",
      },
      {
        BusinessID: BIZ,
        KnowledgeItemID: ITEM2,
        EmbeddingModel: "fake",
        Dimensions: 3,
        ContentHash: "def",
        EmbeddingJson: "not-json",
      },
    ]);
    const rows = await listKnowledgeEmbeddings(BIZ, deps);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.knowledgeItemId).toBe(ITEM1);
    expect(rows[0]?.embedding).toEqual([0.1, 0.2, 0.3]);
    expect(statements[0]?.text).toContain("WHERE BusinessID = @businessId");
    expect(statements[0]?.inputs).toContainEqual(
      expect.objectContaining({ name: "businessId", value: BIZ }),
    );
  });

  it("never writes a record belonging to another tenant", async () => {
    const { deps, statements } = fakeDb();
    const written = await upsertKnowledgeEmbeddings(
      BIZ,
      [
        {
          knowledgeItemId: ITEM1, businessId: BIZ, contentHash: "h1",
          embedding: [1, 0], embeddingModel: "fake", dimensions: 2,
        },
        {
          knowledgeItemId: ITEM2, businessId: OTHER, contentHash: "h2",
          embedding: [0, 1], embeddingModel: "fake", dimensions: 2,
        },
      ],
      deps,
    );
    expect(written).toBe(1);
    expect(statements).toHaveLength(1);
    expect(statements[0]?.text).toContain("MERGE dbo.TblKnowledgeEmbedding");
  });

  it("deletes orphans scoped to the tenant", async () => {
    const { deps, statements } = fakeDb();
    const deleted = await deleteKnowledgeEmbeddings(BIZ, [ITEM1, ITEM2], deps);
    expect(deleted).toBe(2);
    for (const s of statements) {
      expect(s.text).toContain("BusinessID = @businessId");
    }
  });

  it("sync embeds only changed items and deletes orphans", async () => {
    const provider = createDeterministicFakeEmbeddingProvider();
    const items = [
      candidate(ITEM1, "قص شعر", "خدمة قص الشعر للرجال"),
      candidate(ITEM2, "مواعيد العمل", "نعمل يوميا من الصباح"),
    ];
    // First sync against an empty store: both embedded, no orphans.
    const first = fakeDb([]);
    const r1 = await syncKnowledgeEmbeddings({
      businessId: BIZ, items, provider, deps: first.deps,
    });
    expect(r1).toEqual({ embedded: 2, unchanged: 0, orphansDeleted: 0 });

    // Capture the hashes that were written, then sync again with one item
    // removed and the other unchanged: no re-embed, one orphan deleted.
    const { knowledgeContentHash } = await import(
      "@/modules/ai/hybrid-knowledge-search"
    );
    const storedRows = [
      {
        BusinessID: BIZ, KnowledgeItemID: ITEM1, EmbeddingModel: provider.model,
        Dimensions: provider.dimensions,
        ContentHash: knowledgeContentHash(items[0]!),
        EmbeddingJson: JSON.stringify(new Array(provider.dimensions).fill(0)),
      },
      {
        BusinessID: BIZ, KnowledgeItemID: ITEM2, EmbeddingModel: provider.model,
        Dimensions: provider.dimensions,
        ContentHash: knowledgeContentHash(items[1]!),
        EmbeddingJson: JSON.stringify(new Array(provider.dimensions).fill(0)),
      },
    ];
    const second = fakeDb(storedRows);
    const r2 = await syncKnowledgeEmbeddings({
      businessId: BIZ, items: [items[0]!], provider, deps: second.deps,
    });
    expect(r2).toEqual({ embedded: 0, unchanged: 1, orphansDeleted: 1 });
    const deletes = second.statements.filter((s) =>
      s.text.trimStart().startsWith("DELETE"));
    expect(deletes).toHaveLength(1);
    expect(deletes[0]?.inputs).toContainEqual(
      expect.objectContaining({ name: "knowledgeItemId", value: ITEM2 }),
    );
  });
});

function knowledgeItem(id: string, title: string, content: string): KnowledgeItem {
  return {
    knowledgeItemId: id,
    knowledgeBaseId: "kb",
    businessId: BIZ,
    category: "SERVICE",
    title,
    content,
    topicKey: null,
    topicTitle: null,
    isActive: true,
    createdAtUtc: new Date("2026-12-23T00:00:00Z"),
    updatedAtUtc: new Date("2026-12-23T00:00:00Z"),
  };
}

const MESSAGES = [
  {
    direction: "INBOUND" as const,
    textContent: "القص بكام؟",
    createdAtUtc: new Date("2026-12-23T00:00:00Z"),
  },
];

describe("selectKnowledgeForReply fail-open wiring", () => {
  const items = [
    knowledgeItem(ITEM1, "قائمة الأسعار", "أسعار قص الشعر في صفحة الأسعار"),
    knowledgeItem(ITEM2, "مواعيد العمل", "نعمل يوميا"),
  ];

  it("falls back to lexical when the embedding store is unavailable", async () => {
    const selection = await selectKnowledgeForReply({
      businessId: BIZ,
      items,
      recentMessages: MESSAGES,
      deps: {
        createProvider: () => createDeterministicFakeEmbeddingProvider(),
        syncEmbeddings: async () => {
          throw new Error("Invalid object name TblKnowledgeEmbedding");
        },
        loadEmbeddings: async () => [],
      },
    });
    expect(selection.mode).toBe("lexical-fallback");
    expect(selection.reason).toBe("embedding_store_unavailable");
    expect(selection.items.length).toBeGreaterThan(0);
  });

  it("falls back to lexical when no embeddings are stored", async () => {
    const selection = await selectKnowledgeForReply({
      businessId: BIZ,
      items,
      recentMessages: MESSAGES,
      deps: {
        createProvider: () => createDeterministicFakeEmbeddingProvider(),
        syncEmbeddings: async () => ({}),
        loadEmbeddings: async () => [],
      },
    });
    expect(selection.mode).toBe("lexical-fallback");
    expect(selection.reason).toBe("no_stored_embeddings");
  });

  it("falls back to lexical when no provider is configured", async () => {
    const selection = await selectKnowledgeForReply({
      businessId: BIZ,
      items,
      recentMessages: MESSAGES,
      deps: {
        createProvider: () => {
          throw new Error("GEMINI_API_KEY is not configured");
        },
      },
    });
    expect(selection.mode).toBe("lexical-fallback");
    expect(selection.reason).toBe("no_embedding_provider");
  });

  it("hybrid-abstains (empty, no KB dump) on an unanswerable question", async () => {
    const provider = createDeterministicFakeEmbeddingProvider();
    const { embedChangedKnowledge } = await import(
      "@/modules/ai/hybrid-knowledge-search"
    );
    const { records } = await embedChangedKnowledge({
      businessId: BIZ,
      items: items.map((i) => candidate(i.knowledgeItemId, i.title, i.content)),
      stored: [],
      provider,
    });
    const selection = await selectKnowledgeForReply({
      businessId: BIZ,
      items,
      recentMessages: [
        { ...MESSAGES[0]!, textContent: "عندكوا باركينج؟" },
      ],
      deps: {
        createProvider: () => provider,
        syncEmbeddings: async () => ({}),
        loadEmbeddings: async () =>
          records.map((r) => ({
            businessId: r.businessId,
            knowledgeItemId: r.knowledgeItemId,
            contentHash: r.contentHash,
            embeddingModel: r.embeddingModel,
            dimensions: r.dimensions,
            embedding: r.embedding,
          })),
      },
    });
    expect(selection.mode).toBe("hybrid-abstain");
    expect(selection.items).toEqual([]);
  });
});

describe("Arabic light stemming + synonyms (search normalization)", () => {
  it("conflates article/clitic variants", () => {
    expect(stemArabicLight("الحجز")).toBe("حجز");
    expect(stemArabicLight("احجزلي")).toBe("حجز");
    expect(stemArabicLight("الاسعار")).toBe("سعار");
    expect(stemArabicLight("اسعارها")).toBe("سعار");
    expect(stemArabicLight("الحلاقه")).toBe("حلاق");
    expect(stemArabicLight("احجززز")).toBe("حجز");
    expect(stemArabicLight("القص")).toBe("القص");
  });

  it("keeps short tokens and non-Arabic tokens untouched", () => {
    expect(stemArabicLight("حي")).toBe("حي");
    expect(stemArabicLight("فرع")).toBe("فرع");
    expect(stemArabicLight("wifi")).toBe("wifi");
    expect(stemArabicLight("123")).toBe("123");
  });

  it("expands Egyptian question words to answer vocabulary", () => {
    expect(normalizeForSearch("القص بكام")).toContain("سعار");
    expect(normalizeForSearch("بتفتحوا امتى")).toContain("مواعيد");
    expect(normalizeForSearch("انتوا فين")).toContain("لوكيشن");
    expect(normalizeForSearch("ابعت اللينكات")).toContain("روابط");
  });
});
