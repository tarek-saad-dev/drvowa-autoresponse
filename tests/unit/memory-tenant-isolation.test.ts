/**
 * Tenant-isolation hardening (memory system): two businesses that share
 * identical entity IDs (contact / conversation / knowledge item / fact /
 * draft) must never see, inject, rank, approve, or delete each other's
 * knowledge, customer facts, embeddings, conversation summaries, or
 * knowledge gaps — even if a repository/caller hands a service layer a
 * mixed-tenant result set (defense in depth behind the SQL BusinessID
 * filters, which the forgetting e2e suite exercises separately).
 */
import { describe, expect, it, vi } from "vitest";

const A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
/** Same entity id reused by both tenants on purpose. */
const SHARED_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const NOW = new Date("2026-12-23T12:00:00.000Z");

// --- Mocks for owner/gap surfaces (repositories return mixed tenants) ---
const hoisted = vi.hoisted(() => ({
  gapDraft: null as Record<string, unknown> | null,
  gapEvents: [] as Record<string, unknown>[],
  gapDrafts: [] as Record<string, unknown>[],
  crmFacts: [] as Record<string, unknown>[],
  contactIds: [] as string[],
  createdItems: [] as Record<string, unknown>[],
  reviewedDrafts: [] as Record<string, unknown>[],
  hardDeleted: [] as Record<string, unknown>[],
}));

vi.mock("@/modules/ai/knowledge-gap-repository", () => ({
  getKnowledgeGapDraft: vi.fn(async () => hoisted.gapDraft),
  insertKnowledgeGapEvent: vi.fn(async () => undefined),
  listKnowledgeGapDrafts: vi.fn(async () => hoisted.gapDrafts),
  listKnowledgeGapEvents: vi.fn(async () => hoisted.gapEvents),
  reviewKnowledgeGapDraft: vi.fn(async (params: Record<string, unknown>) => {
    hoisted.reviewedDrafts.push(params);
    return true;
  }),
  upsertKnowledgeGapDraft: vi.fn(async () => undefined),
}));
vi.mock("@/modules/knowledge/service", () => ({
  createItem: vi.fn(async (params: Record<string, unknown>) => {
    hoisted.createdItems.push(params);
    return { knowledgeItemId: "dddddddd-dddd-dddd-dddd-dddddddddddd" };
  }),
  listItems: vi.fn(async () => []),
}));
vi.mock("@/modules/crm/repository", () => ({
  getCustomerById: vi.fn(async () => ({
    customerId: SHARED_ID,
    businessId: A,
    assignedUserId: "user-1",
  })),
}));
vi.mock("@/modules/crm/service", () => ({
  requireCrmMembership: vi.fn(async () => ({ role: "OWNER" })),
  requireCrmWriteAccess: vi.fn(async () => ({ role: "OWNER" })),
}));
vi.mock("@/modules/ai/customer-fact-repository", () => ({
  applyCustomerFactPlan: vi.fn(async () => ({
    insertedIds: [],
    supersededIds: [],
    invalidatedIds: [],
  })),
  forgetCustomerMemory: vi.fn(async () => ({
    factsDeleted: 0,
    extractionStatesDeleted: 0,
    conversationMemoriesDeleted: 0,
    gapEventsDeleted: 0,
  })),
  hardDeleteCustomerFact: vi.fn(async (params: Record<string, unknown>) => {
    hoisted.hardDeleted.push(params);
    return true;
  }),
  listActiveCustomerFacts: vi.fn(async () => hoisted.crmFacts),
  listCustomerFactsAsOf: vi.fn(async () => hoisted.crmFacts),
  listContactIdsForCrmCustomer: vi.fn(async () => hoisted.contactIds),
  listCustomerFactsForCrmCustomer: vi.fn(async () => hoisted.crmFacts),
  getExtractionWatermark: vi.fn(async () => 0),
  setExtractionWatermark: vi.fn(async () => undefined),
}));

import { createConversationMemoryPort } from "@/modules/ai/conversation-memory-service";
import type { StoredConversationMemory } from "@/modules/ai/conversation-memory-repository";
import { createCustomerFactPort } from "@/modules/ai/customer-fact-service";
import type { CustomerFact } from "@/modules/ai/customer-facts";
import { searchKnowledgeHybrid } from "@/modules/ai/hybrid-knowledge-search";
import { selectKnowledgeForReply } from "@/modules/ai/knowledge-search-service";
import {
  approveGapDraft,
  listGapClusters,
  rejectGapDraft,
} from "@/modules/ai/knowledge-gap-service";
import {
  deleteOwnerCustomerFact,
  listOwnerCustomerFacts,
} from "@/modules/ai/customer-fact-owner";
import { createDeterministicFakeEmbeddingProvider } from "@/modules/ai/embedding-provider";
import type { KnowledgeItem } from "@/types/domain";

function fact(partial: Partial<CustomerFact>): CustomerFact {
  return {
    id: SHARED_ID,
    businessId: A,
    contactId: SHARED_ID,
    factType: "PREFERRED_BRANCH",
    value: "فرع النشاط الأول",
    source: "CONVERSATION",
    sourceConversationId: null,
    confidence: 0.95,
    validFromUtc: NOW,
    validToUtc: null,
    supersededById: null,
    createdAtUtc: NOW,
    ...partial,
  };
}

function item(partial: Partial<KnowledgeItem>): KnowledgeItem {
  return {
    knowledgeItemId: SHARED_ID,
    knowledgeBaseId: "kb-1",
    businessId: A,
    category: "SERVICE",
    title: "قص شعر",
    content: "سعر قص الشعر عند النشاط الأول مئتان",
    topicKey: null,
    topicTitle: null,
    isActive: true,
    status: "ACTIVE",
    version: 1,
    aliases: [],
    createdAtUtc: NOW,
    updatedAtUtc: NOW,
    ...partial,
  };
}

const customerMsg = [
  {
    direction: "INBOUND" as const,
    textContent: "كام سعر قص الشعر؟",
    createdAtUtc: NOW,
  },
];

describe("knowledge retrieval isolation (identical item ids)", () => {
  it("lexical fallback never returns the other tenant's item", async () => {
    const selection = await selectKnowledgeForReply({
      businessId: A,
      items: [
        item({}),
        item({
          businessId: B,
          content: "سعر قص الشعر عند النشاط الثاني تسعمئة سرّي",
          updatedAtUtc: new Date(NOW.getTime() + 60_000),
        }),
      ],
      recentMessages: customerMsg,
      now: NOW,
      deps: { enabled: false },
    });
    expect(selection.items).toHaveLength(1);
    expect(selection.items[0]?.businessId).toBe(A);
    expect(JSON.stringify(selection.items)).not.toContain("الثاني");
  });

  it("hybrid path resolves hits to this tenant's row, not the same-id foreign row", async () => {
    const provider = createDeterministicFakeEmbeddingProvider();
    const selection = await selectKnowledgeForReply({
      businessId: A,
      items: [
        item({}),
        item({
          businessId: B,
          content: "سعر قص الشعر عند النشاط الثاني تسعمئة سرّي",
          updatedAtUtc: new Date(NOW.getTime() + 60_000),
        }),
      ],
      recentMessages: customerMsg,
      now: NOW,
      deps: {
        createProvider: () => provider,
        syncEmbeddings: async () => undefined,
        // Stored embeddings include a foreign row with the same item id;
        // it must not attach to (or rank) this tenant's item.
        loadEmbeddings: async () => [
          {
            businessId: B,
            knowledgeItemId: SHARED_ID,
            contentHash: "foreign",
            embeddingModel: provider.model,
            dimensions: provider.dimensions,
            embedding: new Array(provider.dimensions).fill(0.5),
          },
        ],
      },
    });
    for (const selected of selection.items) {
      expect(selected.businessId).toBe(A);
    }
    expect(JSON.stringify(selection.items)).not.toContain("الثاني");
  });

  it("hybrid search itself drops foreign candidates before ranking", async () => {
    const result = await searchKnowledgeHybrid({
      businessId: A,
      query: "قص الشعر",
      candidates: [
        { ...item({}), embedding: null },
        {
          ...item({ businessId: B, content: "قص الشعر سرّي للنشاط الثاني" }),
          embedding: null,
        },
      ],
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.results).toHaveLength(1);
      expect(result.results[0]?.item.businessId).toBe(A);
    }
  });
});

describe("customer fact injection isolation (identical contact ids)", () => {
  function portWith(facts: CustomerFact[]) {
    return createCustomerFactPort({
      listActiveFacts: async () => facts,
      applyPlan: async () => ({
        insertedIds: [],
        supersededIds: [],
        invalidatedIds: [],
      }),
      countMessages: async () => 0,
      listMessagesRange: async () => [],
      getWatermark: async () => 0,
      setWatermark: async () => undefined,
      extractor: { extract: async () => [] },
      now: () => NOW,
    });
  }

  it("injects only this tenant+contact's facts", async () => {
    const block = await portWith([
      fact({}),
      fact({ businessId: B, value: "فرع النشاط الثاني السرّي" }),
      fact({
        contactId: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
        factType: "USUAL_SERVICE",
        value: "خدمة عميل آخر",
      }),
    ]).loadBlockForReply({ businessId: A, contactId: SHARED_ID });
    expect(block).toContain("فرع النشاط الأول");
    expect(block).not.toContain("الثاني");
    expect(block).not.toContain("عميل آخر");
  });

  it("owner fact list drops foreign-tenant and unlinked-contact facts", async () => {
    hoisted.contactIds = [SHARED_ID];
    hoisted.crmFacts = [
      fact({}),
      fact({ businessId: B, value: "حقيقة النشاط الثاني" }),
      fact({
        contactId: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
        value: "حقيقة جهة غير مرتبطة",
      }),
    ] as unknown as Record<string, unknown>[];
    const { facts } = await listOwnerCustomerFacts({
      businessId: A,
      userId: "user-1",
      customerId: SHARED_ID,
      includeHistory: true,
    });
    expect(facts).toHaveLength(1);
    expect(facts[0]?.value).toBe("فرع النشاط الأول");
  });

  it("owner delete by a fact id that only exists for the other tenant is not found", async () => {
    hoisted.contactIds = [SHARED_ID];
    hoisted.hardDeleted = [];
    hoisted.crmFacts = [
      fact({ businessId: B, value: "حقيقة النشاط الثاني" }),
    ] as unknown as Record<string, unknown>[];
    await expect(
      deleteOwnerCustomerFact({
        businessId: A,
        userId: "user-1",
        customerId: SHARED_ID,
        factId: SHARED_ID,
      }),
    ).rejects.toThrow(/غير موجودة/);
    expect(hoisted.hardDeleted).toHaveLength(0);
  });
});

describe("conversation summary isolation (identical conversation ids)", () => {
  const foreign: StoredConversationMemory = {
    businessId: B,
    conversationId: SHARED_ID,
    summaryText: "ملخص محادثة النشاط الثاني السرّي",
    summarizedMessageCount: 40,
    slots: {},
    createdAtUtc: NOW,
    updatedAtUtc: NOW,
  };

  it("loadForReply ignores a summary stored for another tenant", async () => {
    const port = createConversationMemoryPort({
      getMemory: async () => foreign,
      upsertMemory: async () => undefined,
      countMessages: async () => 0,
      listMessagesRange: async () => [],
      summarizer: { summarize: async () => "x" },
    });
    const loaded = await port.loadForReply({
      businessId: A,
      conversationId: SHARED_ID,
      recentMessages: [],
    });
    expect(loaded).toBeNull();
  });

  it("refresh never folds a foreign summary into this tenant's memory", async () => {
    const upserts: Record<string, unknown>[] = [];
    const summarizerInputs: Record<string, unknown>[] = [];
    const port = createConversationMemoryPort({
      getMemory: async () => foreign,
      upsertMemory: async (params) => {
        upserts.push(params as unknown as Record<string, unknown>);
      },
      countMessages: async () => 60,
      listMessagesRange: async () => [
        { direction: "INBOUND", textContent: "رسالة عميل النشاط الأول" },
      ],
      summarizer: {
        summarize: async (input) => {
          summarizerInputs.push(input as unknown as Record<string, unknown>);
          return "ملخص جديد للنشاط الأول";
        },
      },
    });
    await port.refreshIfDue({
      businessId: A,
      conversationId: SHARED_ID,
      historyWindowMessages: 10,
    });
    expect(JSON.stringify(summarizerInputs)).not.toContain("الثاني");
    expect(JSON.stringify(upserts)).not.toContain("الثاني");
    for (const upsert of upserts) expect(upsert.businessId).toBe(A);
  });
});

describe("knowledge gap isolation (identical draft ids)", () => {
  const foreignDraft = {
    id: SHARED_ID,
    businessId: B,
    clusterKey: "k".repeat(64),
    title: "مسودة النشاط الثاني",
    content: "محتوى سرّي",
    category: "FAQ",
    aliases: ["سرّي"],
    cause: "MISSING",
    volume: 9,
    priorityScore: 9,
    status: "PENDING",
    approvedKnowledgeItemId: null,
    reviewedByUserId: null,
    reviewedAtUtc: null,
    createdAtUtc: NOW,
    updatedAtUtc: NOW,
  };

  it("approving another tenant's draft id is not found and creates nothing", async () => {
    hoisted.gapDraft = { ...foreignDraft };
    hoisted.createdItems = [];
    hoisted.reviewedDrafts = [];
    await expect(
      approveGapDraft({
        businessId: A,
        userId: "user-1",
        draftId: SHARED_ID,
        content: "إجابة حقيقية كاملة من المالك",
      }),
    ).rejects.toThrow(/غير موجودة/);
    expect(hoisted.createdItems).toHaveLength(0);
    expect(hoisted.reviewedDrafts).toHaveLength(0);
  });

  it("rejecting another tenant's draft id is not found", async () => {
    hoisted.gapDraft = { ...foreignDraft };
    hoisted.reviewedDrafts = [];
    await expect(
      rejectGapDraft({ businessId: A, userId: "user-1", draftId: SHARED_ID }),
    ).rejects.toThrow(/غير موجودة/);
    expect(hoisted.reviewedDrafts).toHaveLength(0);
  });

  it("gap clusters ignore foreign-tenant events", async () => {
    hoisted.gapEvents = [
      {
        id: "1",
        businessId: B,
        conversationId: SHARED_ID,
        eventType: "ABSTENTION",
        normalizedQuestion: "سؤال النشاط الثاني السرّي",
        questionHash: "h",
        bestKeywordScore: 0,
        bestVectorSimilarity: null,
        selectedCount: 0,
        selectionMode: "hybrid-abstain",
        reason: null,
        createdAtUtc: NOW,
      },
    ];
    const { clusters, eventCount } = await listGapClusters({
      businessId: A,
      now: NOW,
    });
    expect(eventCount).toBe(0);
    expect(JSON.stringify(clusters)).not.toContain("الثاني");
  });
});
