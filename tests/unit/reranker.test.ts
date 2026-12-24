import { describe, expect, it } from "vitest";

import {
  embeddingInputText,
  knowledgeContentHash,
} from "@/modules/ai/hybrid-knowledge-search";
import {
  applyRerankOrder,
  createDeterministicFakeReranker,
  createHttpRerankerProvider,
  createRerankerFromEnv,
  RerankerError,
} from "@/modules/ai/reranker";

describe("reranker interface (M5, disabled by default)", () => {
  it("is off unless explicitly enabled with an endpoint", () => {
    expect(createRerankerFromEnv({})).toBeNull();
    expect(createRerankerFromEnv({ RERANKER_ENABLED: "true" })).toBeNull();
    expect(
      createRerankerFromEnv({ RERANKER_ENDPOINT: "https://example.invalid" }),
    ).toBeNull();
    const enabled = createRerankerFromEnv({
      RERANKER_ENABLED: "true",
      RERANKER_ENDPOINT: "https://example.invalid/rerank",
    });
    expect(enabled?.model).toBe("bge-reranker-v2-m3");
  });

  it("fake reranker scores title matches above content-only matches", async () => {
    const reranker = createDeterministicFakeReranker();
    const scores = await reranker.rerank("عندكوا باركينج؟", [
      { id: "a", title: "مواعيد العمل", text: "بنفتح كل يوم" },
      { id: "b", title: "الباركينج والركنة", text: "مكان للعربيات" },
    ]);
    const byId = new Map(scores.map((s) => [s.id, s.score]));
    expect(byId.get("b")!).toBeGreaterThan(byId.get("a")!);
    expect(applyRerankOrder(["a", "b"], scores)).toEqual(["b", "a"]);
  });

  it("applyRerankOrder keeps unscored ids after scored ones, stable", () => {
    expect(
      applyRerankOrder(["a", "b", "c"], [{ id: "c", score: 1 }]),
    ).toEqual(["c", "a", "b"]);
  });

  it("HTTP connector maps index/score and fails loudly on bad payloads", async () => {
    const ok = createHttpRerankerProvider({
      endpoint: "https://example.invalid/rerank",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            results: [
              { index: 1, relevance_score: 0.9 },
              { index: 0, relevance_score: 0.1 },
            ],
          }),
          { status: 200 },
        ),
    });
    const scores = await ok.rerank("سؤال", [
      { id: "a", title: "أ", text: "نص" },
      { id: "b", title: "ب", text: "نص" },
    ]);
    expect(applyRerankOrder(["a", "b"], scores)).toEqual(["b", "a"]);

    const bad = createHttpRerankerProvider({
      endpoint: "https://example.invalid/rerank",
      fetchImpl: async () => new Response("nope", { status: 500 }),
    });
    await expect(
      bad.rerank("سؤال", [{ id: "a", title: "أ", text: "نص" }]),
    ).rejects.toBeInstanceOf(RerankerError);
  });
});

describe("contextual chunks: aliases in embedding text (M5)", () => {
  const base = {
    title: "الركنة قرب الفرع",
    content: "يوجد مكان مخصص للعربيات أمام المدخل",
    topicTitle: "الفروع",
  };

  it("aliases join the embedded text; absent aliases keep the old hash", () => {
    expect(embeddingInputText(base)).not.toContain("باركينج");
    expect(
      embeddingInputText({ ...base, aliases: ["باركينج", "اركن فين"] }),
    ).toContain("باركينج");
    // No aliases -> identical text/hash to pre-M5, so no forced re-embed.
    expect(knowledgeContentHash({ ...base, aliases: [] })).toBe(
      knowledgeContentHash(base),
    );
    expect(
      knowledgeContentHash({ ...base, aliases: ["باركينج"] }),
    ).not.toBe(knowledgeContentHash(base));
  });
});
