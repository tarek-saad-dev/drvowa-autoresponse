import { describe, expect, it, vi } from "vitest";

import {
  createDeterministicFakeEmbeddingProvider,
  createGeminiEmbeddingProvider,
  cosineSimilarity,
  type EmbeddingProvider,
} from "@/modules/ai/embedding-provider";
import {
  embedChangedKnowledge,
  fuseRankingsRrf,
  knowledgeContentHash,
  planReembedding,
  searchKnowledgeHybrid,
  type KnowledgeSearchCandidate,
} from "@/modules/ai/hybrid-knowledge-search";
import { selectRelevantKnowledge } from "@/modules/ai/knowledge-retrieval";
import {
  expandFrancoToken,
  normalizeForSearch,
  normalizeText,
  tokenize,
} from "@/modules/knowledge-ai/normalize";
import type { KnowledgeItem } from "@/types/domain";

const BUSINESS = "business-1";
const OTHER_BUSINESS = "business-2";

function candidate(
  id: string,
  title: string,
  content: string,
  overrides: Partial<KnowledgeSearchCandidate> = {},
): KnowledgeSearchCandidate {
  return {
    knowledgeItemId: id,
    businessId: BUSINESS,
    category: "SERVICE",
    title,
    content,
    topicKey: null,
    topicTitle: null,
    isActive: true,
    updatedAtUtc: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

const prices = candidate("prices", "أسعار الحلاقة", "قص الشعر بـ٢٠٠ جنيه والدقن بـ١٠٠ جنيه");
const booking = candidate("booking", "الحجز والمواعيد", "الحجز بالتليفون والمواعيد من ١٢ ظهرا");
const location = candidate("location", "العنوان والفروع", "فرع جليم وفرع كامب شيزار في اسكندرية");

describe("Arabic normalization (M3)", () => {
  it("folds hamza forms, ى, and ة", () => {
    expect(normalizeText("الأسعار إلى المدرسة")).toBe("الاسعار الي المدرسه");
    expect(normalizeText("آمنة وإيمان")).toBe("امنه وايمان");
  });

  it("removes diacritics and tatweel", () => {
    expect(normalizeText("الحَجْزُ")).toBe("الحجز");
    expect(normalizeText("الحجــــز")).toBe("الحجز");
  });

  it("unifies Arabic-Indic and Extended Arabic-Indic digits", () => {
    expect(normalizeText("السعر ٢٠٠ جنيه")).toBe("السعر 200 جنيه");
    expect(normalizeText("السعر ۲۰۰ جنيه")).toBe("السعر 200 جنيه");
    expect(normalizeText("200")).toBe(normalizeText("٢٠٠"));
  });

  it("applies the same function to index and query sides", () => {
    expect(normalizeForSearch("أَسْعَار الحلاقة")).toBe(
      normalizeForSearch("اسعار الحلاقه"),
    );
  });

  it("expands a percent claim to discount/offer vocabulary (search key only)", () => {
    // The symbol is stripped by normalizeText; without the bridge a
    // percent-only question never lexically reaches خصم/عرض policy items.
    for (const query of [
      "عليها 30% النهارده؟",
      "فيه ٢٥٪ على القص؟",
      "خصم عشرين في المية شغال؟",
      "بالمية كام التخفيض؟",
    ]) {
      const tokens = tokenize(query);
      expect(tokens).toContain("خصم");
      expect(tokens).toContain("عرض");
    }
    // Display normalization is untouched, and implausible magnitudes
    // (>100) are not discount claims.
    expect(normalizeText("عليها 30%")).toBe("عليها 30");
    expect(tokenize("النمو 150% السنة دي")).not.toContain("خصم");
    expect(tokenize("مواعيد الفرع ايه")).not.toContain("خصم");
  });

  it("a percent-claim question retrieves the pricing policy past branch noise", () => {
    const branch = (id: string, name: string): KnowledgeItem => ({
      knowledgeItemId: id,
      knowledgeBaseId: "kb-1",
      businessId: BUSINESS,
      category: "LOCATION_INFO",
      title: `فرع حي ${name}`,
      content: `فرع حي ${name} في شارع النموذج، لوكيشن حي ${name} على الخريطة.`,
      topicKey: null,
      topicTitle: null,
      isActive: true,
      createdAtUtc: new Date("2026-01-01T00:00:00Z"),
      updatedAtUtc: new Date("2026-01-01T00:00:00Z"),
    });
    const policy: KnowledgeItem = {
      knowledgeItemId: "policy",
      knowledgeBaseId: "kb-1",
      businessId: BUSINESS,
      category: "POLICY",
      title: "قاعدة التعامل مع الأسعار",
      content:
        "لا يجوز إعطاء خصم أو عرض غير موجود في النظام، والأسعار المعتمدة هي أسعار النظام الحالية.",
      topicKey: null,
      topicTitle: null,
      isActive: true,
      createdAtUtc: new Date("2026-01-01T00:00:00Z"),
      updatedAtUtc: new Date("2026-01-01T00:00:00Z"),
    };
    const selected = selectRelevantKnowledge({
      items: [
        branch("b1", "الورد"),
        branch("b2", "الياسمين"),
        {
          ...branch("r1", "الورد"),
          title: "رابط تقييم فرع حي الورد",
        },
        {
          ...branch("r2", "الياسمين"),
          title: "رابط تقييم فرع حي الياسمين",
        },
        policy,
      ],
      recentMessages: [{
        direction: "INBOUND",
        textContent: "أول مرة أجي عليها 40% في حي الورد صح؟",
        createdAtUtc: new Date(),
      }],
    });
    expect(selected.map((item) => item.knowledgeItemId)).toContain("policy");
  });
});

describe("Franco aliases (M3)", () => {
  it("maps common Franco spellings to normalized Arabic", () => {
    expect(expandFrancoToken("as3ar")).toBe("اسعار");
    expect(expandFrancoToken("a7gez")).toBe("احجز");
    expect(expandFrancoToken("emta")).toBe("امتي");
    // light stemming: أسعار/الأسعار both stem to سعار on index and query sides
    expect(normalizeForSearch("as3ar el7ala2")).toContain("سعار");
  });

  it("handles the attached definite article", () => {
    expect(expandFrancoToken("elas3ar")).toBe("الاسعار");
  });

  it("tokenize expands Franco so keyword search matches Arabic knowledge", () => {
    // stemmed + synonym-expanded (امتى → متي + مواعيد)
    expect(tokenize("a7gez emta")).toEqual(["حجز", "متي", "مواعيد"]);
    expect(tokenize("عاوز احجز امتى")).toContain("حجز");
  });

  it("existing selectRelevantKnowledge now matches a Franco query", () => {
    const items: KnowledgeItem[] = [prices, booking, location].map((item) => ({
      ...item,
      knowledgeBaseId: "kb-1",
      createdAtUtc: new Date("2026-01-01T00:00:00Z"),
    }));
    const selected = selectRelevantKnowledge({
      items,
      recentMessages: [{
        direction: "INBOUND",
        textContent: "as3ar el7ala2a bekam",
        createdAtUtc: new Date(),
      }],
    });
    expect(selected[0]?.knowledgeItemId).toBe("prices");
  });
});

describe("RRF fusion (M3)", () => {
  it("fuses rankings with k=60", () => {
    const fused = fuseRankingsRrf([["a", "b", "c"], ["b", "a", "d"]]);
    const byId = new Map(fused.map((entry) => [entry.id, entry.rrfScore]));
    expect(byId.get("a")).toBeCloseTo(1 / 61 + 1 / 62, 10);
    expect(byId.get("b")).toBeCloseTo(1 / 62 + 1 / 61, 10);
    expect(byId.get("c")).toBeCloseTo(1 / 63, 10);
    expect(fused.map((entry) => entry.id).slice(0, 2).sort()).toEqual(["a", "b"]);
    expect(fused[fused.length - 1]?.id).toBe("d");
  });

  it("an item ranked by both signals beats one ranked first by only one", () => {
    const fused = fuseRankingsRrf([["x", "shared"], ["y", "shared"]]);
    expect(fused[0]?.id).toBe("shared");
  });
});

describe("hybrid search + abstention (M3)", () => {
  it("finds Arabic knowledge from a Franco query (keyword path)", async () => {
    const result = await searchKnowledgeHybrid({
      businessId: BUSINESS,
      query: "as3ar el7ala2a",
      candidates: [prices, booking, location],
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.results[0]?.item.knowledgeItemId).toBe("prices");
    }
  });

  it("fuses keyword and vector rankings via RRF", async () => {
    const provider = createDeterministicFakeEmbeddingProvider();
    const result = await searchKnowledgeHybrid({
      businessId: BUSINESS,
      query: "مواعيد الحجز امتى",
      candidates: [prices, booking, location],
      embeddingProvider: provider,
      embedMissingCandidates: true,
      // Fake embeddings are lexical; use a low bar to exercise fusion only.
      minVectorSimilarity: 0.1,
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.results[0]?.item.knowledgeItemId).toBe("booking");
      expect(result.results[0]?.keywordRank).not.toBeNull();
      expect(result.results[0]?.vectorRank).not.toBeNull();
      expect(result.results[0]?.rrfScore).toBeGreaterThan(1 / 61);
    }
  });

  it("always filters other tenants and inactive items before ranking", async () => {
    const foreign = candidate("foreign", "أسعار الحلاقة", "قص الشعر بـ50 جنيه", {
      businessId: OTHER_BUSINESS,
    });
    const inactive = candidate("inactive", "أسعار الحلاقة", "قص الشعر بـ60 جنيه", {
      isActive: false,
    });
    const result = await searchKnowledgeHybrid({
      businessId: BUSINESS,
      query: "اسعار الحلاقة",
      candidates: [foreign, inactive, prices],
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.results.map((hit) => hit.item.knowledgeItemId)).toEqual(["prices"]);
    }
  });

  it("abstains/escalates instead of returning weak content", async () => {
    const result = await searchKnowledgeHybrid({
      businessId: BUSINESS,
      query: "بتعملوا مساج وتدليك للجسم",
      candidates: [prices, booking, location],
    });
    expect(result.status).toBe("abstain");
    if (result.status === "abstain") {
      expect(result.action).toBe("escalate");
      expect(result.reason).toBe("below_threshold");
      expect(result.bestKeywordScore).toBe(0);
    }
  });

  it("abstains when vector evidence is also below threshold", async () => {
    const provider = createDeterministicFakeEmbeddingProvider();
    const result = await searchKnowledgeHybrid({
      businessId: BUSINESS,
      query: "طقس بكره في القاهرة عامل ايه",
      candidates: [prices, booking],
      embeddingProvider: provider,
      embedMissingCandidates: true,
      minVectorSimilarity: 0.9,
    });
    expect(result.status).toBe("abstain");
  });

  it("abstains on empty query and on no eligible candidates", async () => {
    const empty = await searchKnowledgeHybrid({
      businessId: BUSINESS,
      query: "؟؟؟",
      candidates: [prices],
    });
    expect(empty).toMatchObject({ status: "abstain", reason: "empty_query" });

    const none = await searchKnowledgeHybrid({
      businessId: BUSINESS,
      query: "اسعار",
      candidates: [{ ...prices, businessId: OTHER_BUSINESS }],
    });
    expect(none).toMatchObject({ status: "abstain", reason: "no_candidates" });
  });
});

describe("content_hash re-embedding (M3)", () => {
  it("hash ignores cosmetic edits but catches real changes", () => {
    const base = knowledgeContentHash(prices);
    expect(knowledgeContentHash({ ...prices, title: "أسعــار الحلاقة" })).toBe(base);
    expect(knowledgeContentHash({ ...prices, content: "قص الشعر بـ200 جنيه والدقن بـ100 جنيه" })).toBe(base);
    expect(knowledgeContentHash({ ...prices, content: "قص الشعر بـ250 جنيه" })).not.toBe(base);
  });

  it("planReembedding embeds only changed items and reports orphans", () => {
    const changed = { ...booking, content: "الحجز واتساب فقط" };
    const plan = planReembedding({
      businessId: BUSINESS,
      items: [prices, changed, { ...location, isActive: false }],
      stored: [
        { knowledgeItemId: "prices", contentHash: knowledgeContentHash(prices) },
        { knowledgeItemId: "booking", contentHash: knowledgeContentHash(booking) },
        { knowledgeItemId: "location", contentHash: knowledgeContentHash(location) },
        { knowledgeItemId: "deleted", contentHash: "whatever" },
      ],
    });
    expect(plan.toEmbed.map((item) => item.knowledgeItemId)).toEqual(["booking"]);
    expect(plan.unchangedIds).toEqual(["prices"]);
    expect(plan.orphanIds.sort()).toEqual(["deleted", "location"]);
  });

  it("a model switch forces re-embedding", () => {
    const plan = planReembedding({
      businessId: BUSINESS,
      items: [prices],
      stored: [{
        knowledgeItemId: "prices",
        contentHash: knowledgeContentHash(prices),
        embeddingModel: "old-model",
      }],
      embeddingModel: "gemini-embedding-001",
    });
    expect(plan.toEmbed).toHaveLength(1);
  });

  it("embedChangedKnowledge calls the provider only for changed items", async () => {
    const fake = createDeterministicFakeEmbeddingProvider();
    const embed = vi.fn(fake.embed);
    const provider: EmbeddingProvider = { ...fake, embed };
    const changed = { ...booking, content: "الحجز واتساب فقط" };

    const { records, unchangedIds, orphanIds } = await embedChangedKnowledge({
      businessId: BUSINESS,
      items: [prices, changed],
      stored: [
        { knowledgeItemId: "prices", contentHash: knowledgeContentHash(prices), embeddingModel: fake.model },
        { knowledgeItemId: "booking", contentHash: knowledgeContentHash(booking), embeddingModel: fake.model },
        { knowledgeItemId: "gone", contentHash: "x" },
      ],
      provider,
    });

    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed.mock.calls[0]?.[0]).toHaveLength(1);
    expect(records.map((record) => record.knowledgeItemId)).toEqual(["booking"]);
    expect(records[0]?.contentHash).toBe(knowledgeContentHash(changed));
    expect(unchangedIds).toEqual(["prices"]);
    expect(orphanIds).toEqual(["gone"]);
  });
});

describe("embedding providers (M3)", () => {
  it("fake provider is deterministic and similarity reflects shared vocabulary", async () => {
    const provider = createDeterministicFakeEmbeddingProvider();
    const [a, b, c] = await provider.embed(
      ["اسعار قص الشعر", "اسعار قص الشعر والدقن", "عنوان الفرع في جليم"],
      "RETRIEVAL_DOCUMENT",
    );
    const [aAgain] = await provider.embed(["اسعار قص الشعر"], "RETRIEVAL_QUERY");
    expect(aAgain).toEqual(a);
    expect(cosineSimilarity(a!, b!)).toBeGreaterThan(cosineSimilarity(a!, c!));
  });

  it("Gemini provider passes task type + dimensionality and normalizes", async () => {
    const embedContent = vi.fn(async () => ({
      embeddings: [{ values: [3, 4] }, { values: [0, 5] }],
    }));
    const provider = createGeminiEmbeddingProvider({
      dimensions: 768,
      client: { models: { embedContent } },
    });
    const vectors = await provider.embed(["نص أول", "نص ثاني"], "RETRIEVAL_DOCUMENT");
    expect(embedContent).toHaveBeenCalledWith(expect.objectContaining({
      model: "gemini-embedding-001",
      contents: ["نص أول", "نص ثاني"],
      config: expect.objectContaining({
        taskType: "RETRIEVAL_DOCUMENT",
        outputDimensionality: 768,
      }),
    }));
    expect(vectors[0]).toEqual([0.6, 0.8]);
    expect(vectors[1]).toEqual([0, 1]);
  });

  it("Gemini provider fails loudly without a key (no silent degradation)", () => {
    const previous = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      expect(() => createGeminiEmbeddingProvider()).toThrowError(
        /GEMINI_API_KEY is not configured/,
      );
    } finally {
      if (previous !== undefined) process.env.GEMINI_API_KEY = previous;
    }
  });
});
