import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { factsAsOf, type CustomerFact } from "@/modules/ai/customer-facts";
import {
  classifyGapCause,
  clusterGapEvents,
  detectGapSignal,
  detectRephrase,
  draftProposalFromCluster,
  knowledgeTokenSets,
  normalizeGapQuestion,
  type KnowledgeGapEvent,
} from "@/modules/ai/knowledge-gap";
import { createKnowledgeGapPort } from "@/modules/ai/knowledge-gap-service";
import { buildOwnerWeeklyReport } from "@/modules/ai/owner-report";

const NOW = new Date("2026-12-23T12:00:00.000Z");

function event(
  partial: Partial<KnowledgeGapEvent> & { question: string },
): KnowledgeGapEvent {
  const { question, ...rest } = partial;
  return {
    id: `event-${Math.random()}`,
    businessId: "business-1",
    conversationId: null,
    eventType: "ABSTENTION",
    normalizedQuestion: normalizeGapQuestion(question),
    questionHash: "hash",
    bestKeywordScore: 0,
    bestVectorSimilarity: null,
    selectedCount: 0,
    selectionMode: "hybrid-abstain",
    reason: "below_threshold",
    createdAtUtc: NOW,
    ...rest,
  };
}

describe("gap question normalization (privacy shape)", () => {
  it("redacts phones, emails and URLs and truncates", () => {
    const normalized = normalizeGapQuestion(
      "عندكوا باركينج؟ رقمي 0100 000 0000 وإيميلي a@b.com وشوف https://x.example/y",
    );
    expect(normalized).not.toContain("0100");
    expect(normalized).not.toContain("a@b");
    expect(normalized).not.toContain("http");
    expect(normalized).toContain("باركينج");
    expect(normalizeGapQuestion("سؤال ".repeat(200)).length).toBeLessThanOrEqual(240);
  });

  it("normalizes Franco and Arabic into the same token space", () => {
    expect(normalizeGapQuestion("fein el far3?")).toContain("فرع");
  });
});

describe("gap signal detection", () => {
  it("records abstention, miss and low-score; ignores greetings and strong hits", () => {
    expect(
      detectGapSignal({
        query: "عندكوا باركينج؟",
        mode: "hybrid-abstain",
        reason: "below_threshold",
        selectedCount: 0,
      })?.eventType,
    ).toBe("ABSTENTION");
    expect(
      detectGapSignal({
        query: "عندكوا باركينج؟",
        mode: "hybrid-abstain",
        reason: "no_valid_knowledge",
        selectedCount: 0,
      })?.eventType,
    ).toBe("RETRIEVAL_MISS");
    expect(
      detectGapSignal({
        query: "بتقبلوا فيزا؟",
        mode: "lexical-fallback",
        selectedCount: 0,
      })?.eventType,
    ).toBe("RETRIEVAL_MISS");
    expect(
      detectGapSignal({
        query: "بتقبلوا فيزا؟",
        mode: "hybrid",
        selectedCount: 3,
        bestKeywordScore: 1,
        bestVectorSimilarity: 0.6,
      })?.eventType,
    ).toBe("LOW_SCORE");
    expect(
      detectGapSignal({
        query: "القص بكام؟",
        mode: "hybrid",
        selectedCount: 3,
        bestKeywordScore: 20,
        bestVectorSimilarity: 0.9,
      }),
    ).toBeNull();
    expect(
      detectGapSignal({
        query: "ازيك",
        mode: "hybrid-abstain",
        reason: "below_threshold",
        selectedCount: 0,
      }),
    ).toBeNull();
  });

  it("detects customer rephrase after an answer", () => {
    const rephrase = detectRephrase([
      { direction: "INBOUND", textContent: "عندكوا باركينج قريب من الفرع؟" },
      { direction: "OUTBOUND", textContent: "لحظة واحدة" },
      { direction: "INBOUND", textContent: "يعني فيه مكان أركن فيه جنب الفرع؟" },
    ]);
    expect(rephrase).not.toBeNull();
    expect(
      detectRephrase([
        { direction: "INBOUND", textContent: "عندكوا باركينج؟" },
        { direction: "INBOUND", textContent: "والقص بكام؟" },
      ]),
    ).toBeNull();
  });
});

describe("clustering, cause classification, ranking", () => {
  const events = [
    event({ question: "عندكوا باركينج؟", createdAtUtc: new Date("2026-12-20T00:00:00Z") }),
    event({ question: "عندكو باركنج قريب؟", eventType: "ESCALATION", createdAtUtc: new Date("2026-12-21T00:00:00Z") }),
    event({ question: "فيه باركينج قريب من الفرع؟", createdAtUtc: new Date("2026-12-22T00:00:00Z") }),
    event({ question: "بتقبلوا فيزا ولا كاش؟", createdAtUtc: new Date("2026-12-22T00:00:00Z") }),
  ];

  it("clusters typo variants of one question and ranks by volume x cost", () => {
    const clusters = clusterGapEvents(events);
    expect(clusters[0]!.volume).toBeGreaterThanOrEqual(2);
    expect(clusters[0]!.priorityScore).toBeGreaterThan(clusters.at(-1)!.priorityScore);
    const total = clusters.reduce((sum, c) => sum + c.volume, 0);
    expect(total).toBe(events.length);
  });

  it("classifies causes with and without knowledge context", () => {
    expect(classifyGapCause(normalizeGapQuestion("الطقس ايه النهارده؟")).cause)
      .toBe("OUT_OF_SCOPE");
    expect(classifyGapCause(normalizeGapQuestion("سمعت عن عرض خصم؟")).cause)
      .toBe("STALE");
    const valid = knowledgeTokenSets([
      { title: "الدفع", content: "بنقبل فيزا وكاش في كل الفروع", aliases: [] },
    ]);
    expect(
      classifyGapCause(normalizeGapQuestion("بتقبلوا فيزا ولا كاش؟"), {
        validItemTokenSets: valid,
      }).cause,
    ).toBe("NOT_RETRIEVED");
    expect(
      classifyGapCause(normalizeGapQuestion("عندكوا باركينج؟"), {
        validItemTokenSets: valid,
      }).cause,
    ).toBe("MISSING");
    const stale = knowledgeTokenSets([
      { title: "عرض الافتتاح", content: "خصم الافتتاح على القص", aliases: [] },
    ]);
    expect(
      classifyGapCause(normalizeGapQuestion("خصم الافتتاح على القص لسه شغال؟"), {
        staleItemTokenSets: stale,
      }).cause,
    ).toBe("STALE");
  });

  it("draft proposal carries a placeholder, never an invented answer", () => {
    const [cluster] = clusterGapEvents(events);
    const draft = draftProposalFromCluster(cluster!);
    expect(draft.content).toContain("[اكتب الإجابة الصحيحة هنا]");
    expect(draft.aliases.length).toBeGreaterThan(0);
    expect(draft.volume).toBe(cluster!.volume);
  });
});

describe("recording port (fail-open seam)", () => {
  it("records selection + rephrase + escalation through the injected writer", async () => {
    const inserted: Array<Record<string, unknown>> = [];
    const port = createKnowledgeGapPort({
      insertEvent: async (params) => {
        inserted.push(params as unknown as Record<string, unknown>);
      },
    });
    const recorded = await port.recordSelectionGap({
      businessId: "b",
      conversationId: "c",
      query: "عندكوا باركينج قريب من الفرع؟",
      mode: "hybrid-abstain",
      reason: "below_threshold",
      selectedCount: 0,
      recentMessages: [
        { direction: "INBOUND", textContent: "فيه باركينج جنب الفرع؟" },
        { direction: "OUTBOUND", textContent: "لحظة" },
        { direction: "INBOUND", textContent: "يعني مكان أركن فيه جنب الفرع؟" },
      ],
    });
    expect(recorded).toContain("ABSTENTION");
    await port.recordEscalationGap({
      businessId: "b",
      conversationId: "c",
      query: "عاوز أكلم حد بني آدم",
      reason: "GEMINI_FAILED",
    });
    expect(inserted.map((row) => row.eventType)).toContain("ESCALATION");
    for (const row of inserted) {
      expect(String(row.normalizedQuestion)).not.toMatch(/\d{7,}/);
    }
  });
});

describe("owner weekly report + reflection (M5/M6)", () => {
  it("builds ranked gaps, complaints, expiring, memory numbers and suggestions", () => {
    const clusters = clusterGapEvents([
      event({ question: "عندكوا باركينج؟" }),
      event({ question: "عندكو باركنج قريب؟", eventType: "ESCALATION" }),
    ]);
    const report = buildOwnerWeeklyReport({
      now: NOW,
      clusters,
      complaints: [
        { value: "شكوى تأخير — الحل: اعتذار", validFromUtc: NOW, confidence: 0.7 },
      ],
      expiringSoon: [
        { title: "عرض الشتاء", reasons: ["EXPIRING_SOON"], dueAtUtc: NOW },
      ],
      memory: {
        gapEventsThisWeek: 2,
        gapEventsPreviousWeek: 1,
        gapClusters: clusters.length,
        pendingDrafts: 1,
        activeCustomerFacts: 5,
        conversationMemories: null,
        knowledgeItemsActive: 27,
        knowledgeItemsValidNow: 26,
        knowledgeEmbeddings: 26,
      },
      unavailableSections: ["ملخصات المحادثة"],
    });
    expect(report.topGaps.length).toBeGreaterThan(0);
    expect(report.reflection.gapVolumeDelta).toBe(1);
    expect(report.reflection.gapVolumeDeltaPct).toBe(100);
    expect(report.reflection.suggestions.length).toBeGreaterThan(0);
    expect(report.markdown).toContain("تقرير المالك الأسبوعي");
    expect(report.markdown).toContain("لا يُرسل");
    expect(report.markdown).toContain("عرض الشتاء");
  });
});

describe("temporal facts as-of (M6)", () => {
  const fact = (partial: Partial<CustomerFact>): CustomerFact => ({
    id: "f1",
    businessId: "b",
    contactId: "c",
    factType: "PREFERRED_BRANCH",
    value: "حي النور",
    source: "CONVERSATION",
    sourceConversationId: null,
    confidence: 0.9,
    validFromUtc: new Date("2026-12-01T00:00:00Z"),
    validToUtc: new Date("2026-12-10T00:00:00Z"),
    supersededById: "f2",
    createdAtUtc: new Date("2026-12-01T00:00:00Z"),
    ...partial,
  });

  it("answers what was true on date X from invalidation history", () => {
    const facts = [
      fact({}),
      fact({
        id: "f2",
        value: "حي السلام",
        validFromUtc: new Date("2026-12-10T00:00:00Z"),
        validToUtc: null,
        supersededById: null,
      }),
    ];
    expect(factsAsOf(facts, new Date("2026-12-05T00:00:00Z")).map((f) => f.value))
      .toEqual(["حي النور"]);
    expect(factsAsOf(facts, new Date("2026-12-15T00:00:00Z")).map((f) => f.value))
      .toEqual(["حي السلام"]);
    expect(factsAsOf(facts, new Date("2026-11-01T00:00:00Z"))).toEqual([]);
  });
});

describe("migration 121 + deletion/snapshot contracts", () => {
  const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

  it("migration creates gap event + draft tables with checks and indexes", () => {
    const sql = read("db/migrations/121_knowledge_gap_events.sql");
    expect(sql).toContain("CREATE TABLE dbo.TblKnowledgeGapEvent");
    expect(sql).toContain("CREATE TABLE dbo.TblKnowledgeGapDraft");
    expect(sql).toContain("NormalizedQuestion NVARCHAR(240)");
    expect(sql).not.toContain("ContactID UNIQUEIDENTIFIER");
    expect(sql).toContain("UQ_TblKnowledgeGapDraft_Business_Cluster");
    expect(sql).toContain("NOT applied by this change");
  });

  it("workspace deletion, purge, reset and snapshot cover gap tables", () => {
    const deletion = read("src/modules/platform-admin/delete-workspace.ts");
    // optional: OBJECT_ID-guarded so deletion works before migration 121.
    expect(deletion).toContain(
      '{ table: "TblKnowledgeGapDraft", where: B, optional: true }',
    );
    expect(deletion).toContain(
      '{ table: "TblKnowledgeGapEvent", where: B, optional: true }',
    );
    expect(
      deletion.indexOf('{ table: "TblKnowledgeGapDraft"'),
    ).toBeLessThan(deletion.indexOf('{ table: "TblKnowledgeItem"'));
    const purge = read("src/modules/messaging/privacy-purge-service.ts");
    expect(purge).toContain("DELETE g FROM dbo.TblKnowledgeGapEvent g");
    const reset = read("src/modules/messaging/workspace-reset-service.ts");
    expect(reset).toContain("DELETE FROM dbo.TblKnowledgeGapEvent WHERE BusinessID=@businessId");
    expect(reset).toContain("DELETE FROM dbo.TblKnowledgeGapDraft WHERE BusinessID=@businessId");
    const schema = read("src/modules/workspace-snapshot/schema.ts");
    expect(schema).toContain("TblKnowledgeGapEvent");
    expect(schema).not.toContain("knowledgeGaps:");
  });

  it("orchestrator records gaps fail-open after the private-contact check", () => {
    const orchestrator = read("src/modules/ai/orchestrator.ts");
    expect(orchestrator).toContain("recordSelectionGap");
    expect(orchestrator).toContain("recordEscalationGap");
    expect(orchestrator).toContain("knowledge_gap_record_failed");
  });
});

describe("gap eval measurement (synthetic, mechanics only)", () => {
  it("clusters known groups, classifies causes, gates drafts", async () => {
    const { runGapEval } = await import("@/modules/ai/eval/gap-eval");
    const report = runGapEval();
    expect(report.groupsClusteredCorrectly).toBe(report.groupsTotal);
    expect(report.causesCorrect).toBe(report.causesTotal);
    expect(report.draftProposals).toBe(3);
    expect(report.topCluster?.volume).toBe(3);
  });
});
