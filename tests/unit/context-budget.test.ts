import { describe, expect, it } from "vitest";

import {
  checkCallBudget,
  CONTEXT_BUDGET,
  emptyCallMeter,
  enforceContextBudget,
  estimateApproxTokens,
  measureContext,
} from "@/modules/ai/context-budget";

const FACTS_HEADER = "CUSTOMER MEMORY (facts).\nINFORM, NEVER AUTHORIZE: rule.";
const MEMORY_HEADER = "CONVERSATION MEMORY.\nUNVERIFIED CONTEXT ONLY: rule.";

function factsBlock(lines: number, lineChars = 60): string {
  return [
    FACTS_HEADER,
    ...Array.from({ length: lines }, (_, i) => `- حقيقة ${i}: ${"س".repeat(lineChars)}`),
  ].join("\n");
}

describe("measure + token estimate", () => {
  it("measures chars and conservative approx tokens per section", () => {
    const measure = measureContext({
      knowledge: "ك".repeat(250),
      customerFacts: "ك".repeat(100),
      memory: null,
      liveContext: "",
      history: ["مرحبا", "أهلا"],
    });
    expect(measure.knowledge).toEqual({ chars: 250, approxTokens: 100 });
    expect(measure.customerFacts.approxTokens).toBe(40);
    expect(measure.memory.chars).toBe(0);
    expect(measure.total.chars).toBe(250 + 100 + 6 + 5);
    expect(estimateApproxTokens(0)).toBe(0);
    expect(estimateApproxTokens(Number.NaN)).toBe(0);
  });

  it("call budget flags model/embedding overruns", () => {
    const meter = { ...emptyCallMeter(), modelCalls: 2, embeddingCalls: 9, embeddingTexts: 500 };
    const verdict = checkCallBudget(meter);
    expect(verdict.withinBudget).toBe(false);
    expect(verdict.violations).toHaveLength(3);
    expect(checkCallBudget({ ...emptyCallMeter(), modelCalls: 1, embeddingCalls: 2, embeddingTexts: 7 }).withinBudget).toBe(true);
  });
});

describe("enforceContextBudget", () => {
  it("leaves an in-budget reply byte-identical with no steps", () => {
    const result = enforceContextBudget({
      knowledgeItems: ["[FAQ] الأسعار\nقص الشعر متاح"],
      customerFacts: factsBlock(2),
      memory: `${MEMORY_HEADER}\nطلب العميل: قص`,
      liveContext: "LIVE ERP: ok",
      history: ["عاوز أحجز بكرة"],
    });
    expect(result.steps).toEqual([]);
    expect(result.after).toEqual(result.before);
    expect(result.stillOverBudget).toBe(false);
  });

  it("caps a giant history message and total, keeping the newest", () => {
    const result = enforceContextBudget({
      knowledgeItems: [],
      customerFacts: null,
      memory: null,
      liveContext: null,
      history: ["ق".repeat(50_000), "رسالة قديمة ".repeat(500), "آخر رسالة من العميل"],
    });
    expect(result.steps).toContain("history_message_truncated");
    expect(result.after.history.chars).toBeLessThanOrEqual(CONTEXT_BUDGET.maxHistoryChars + 3);
    expect(result.sections.history.at(-1)).toBe("آخر رسالة من العميل");
    expect(result.sections.history.every((l) => l.length <= CONTEXT_BUDGET.maxHistoryMessageChars)).toBe(true);
  });

  it("per-section ceilings: facts/memory shrink by whole lines, header kept", () => {
    const result = enforceContextBudget({
      knowledgeItems: [],
      customerFacts: factsBlock(100),
      memory: [MEMORY_HEADER, ...Array.from({ length: 50 }, (_, i) => `سطر ${i} ${"م".repeat(80)}`)].join("\n"),
      liveContext: null,
      history: [],
    });
    expect(result.after.customerFacts.chars).toBeLessThanOrEqual(CONTEXT_BUDGET.maxCustomerFactsChars);
    expect(result.after.memory.chars).toBeLessThanOrEqual(CONTEXT_BUDGET.maxMemoryChars);
    expect(result.sections.customerFacts).toContain("INFORM, NEVER AUTHORIZE");
    expect(result.sections.memory).toContain("UNVERIFIED CONTEXT ONLY");
    expect(result.steps).toContain("customer_facts_shrunk");
    expect(result.steps).toContain("memory_shrunk");
  });

  it("total ceiling ladder: facts shrink first, knowledge untouched", () => {
    const knowledge = ["ك".repeat(9_000)];
    const result = enforceContextBudget({
      knowledgeItems: knowledge,
      customerFacts: factsBlock(20), // ~1.4k
      memory: `${MEMORY_HEADER}\n${"م".repeat(1_000)}`,
      liveContext: "ل".repeat(3_000),
      history: Array.from({ length: 4 }, () => "ه".repeat(1_500)),
      limits: { maxTotalInjectedChars: 19_500 },
    });
    expect(result.after.total.chars).toBeLessThanOrEqual(19_500);
    expect(result.knowledgeItems).toEqual(knowledge);
    expect(result.steps).toContain("customer_facts_shrunk");
    expect(result.steps).not.toContain("knowledge_shrunk");
  });

  it("ladder continues: facts dropped, then memory, knowledge last", () => {
    const result = enforceContextBudget({
      knowledgeItems: ["أ".repeat(4_000), "ب".repeat(4_000), "ج".repeat(4_000)],
      customerFacts: factsBlock(10),
      memory: `${MEMORY_HEADER}\n${"م".repeat(900)}`,
      liveContext: null,
      history: Array.from({ length: 4 }, () => "ه".repeat(1_250)),
      limits: { maxTotalInjectedChars: 10_000 },
    });
    expect(result.after.total.chars).toBeLessThanOrEqual(10_000);
    expect(result.sections.customerFacts).toBeNull();
    expect(result.sections.memory).toBeNull();
    // Knowledge degraded last and by dropping tail items whole.
    expect(result.knowledgeKeptIndexes).toEqual([0]);
    expect(result.steps).toEqual(
      expect.arrayContaining(["customer_facts_dropped", "memory_dropped", "knowledge_shrunk"]),
    );
  });

  it("reports stillOverBudget when history+ERP alone exceed the ceiling", () => {
    const result = enforceContextBudget({
      knowledgeItems: ["ك".repeat(5_000)],
      customerFacts: factsBlock(5),
      memory: `${MEMORY_HEADER}\nملخص`,
      liveContext: "ل".repeat(4_000),
      history: Array.from({ length: 4 }, () => "ه".repeat(2_000)),
      limits: { maxTotalInjectedChars: 6_000 },
    });
    expect(result.stillOverBudget).toBe(true);
    // Everything degradable was degraded; history/ERP survive intact.
    expect(result.sections.customerFacts).toBeNull();
    expect(result.sections.memory).toBeNull();
    expect(result.knowledgeItems).toEqual([]);
    expect(result.after.history.chars).toBeGreaterThan(6_000);
  });

  it("empty/garbage sections normalize to null/empty without throwing", () => {
    const result = enforceContextBudget({
      knowledgeItems: ["", "معرفة"],
      customerFacts: "   ",
      memory: null,
      liveContext: null,
      history: ["", "مرحبا"],
    });
    expect(result.knowledgeItems).toEqual(["معرفة"]);
    expect(result.knowledgeKeptIndexes).toEqual([1]);
    expect(result.sections.customerFacts).toBeNull();
    expect(result.steps).toEqual([]);
  });
});
