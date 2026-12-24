import { describe, expect, it, vi } from "vitest";

import type { MemoryMessage } from "@/modules/ai/conversation-memory";
import {
  deterministicFactExtractor,
  type CustomerFact,
  type PlannedFactAction,
} from "@/modules/ai/customer-facts";
import {
  forgetCustomerMemory,
  type CustomerFactDbDeps,
} from "@/modules/ai/customer-fact-repository";
import {
  createCustomerFactPort,
  FACT_EXTRACTION_BATCH_MESSAGES,
  type CustomerFactDeps,
} from "@/modules/ai/customer-fact-service";

const NOW = new Date("2026-12-23T12:00:00.000Z");
const SCOPE = { businessId: "business-1", contactId: "contact-1" };

function fact(partial: Partial<CustomerFact>): CustomerFact {
  return {
    id: "fact-1",
    businessId: SCOPE.businessId,
    contactId: SCOPE.contactId,
    factType: "PREFERRED_BRANCH",
    value: "حي النور",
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

function fakeDeps(overrides: Partial<CustomerFactDeps> = {}) {
  const state = {
    watermark: 0,
    totalMessages: 0,
    messages: [] as MemoryMessage[],
    activeFacts: [] as CustomerFact[],
    appliedActions: [] as PlannedFactAction[],
  };
  const deps: CustomerFactDeps = {
    listActiveFacts: vi.fn(async () => state.activeFacts),
    applyPlan: vi.fn(async (params: Parameters<CustomerFactDeps["applyPlan"]>[0]) => {
      state.appliedActions = params.actions;
      return {
        insertedIds: params.actions
          .filter((a) => a.kind === "insert" || a.kind === "supersede")
          .map((_, i) => `new-${i}`),
        supersededIds: params.actions
          .filter((a) => a.kind === "supersede")
          .map((a) => (a as { oldFactId: string }).oldFactId),
        invalidatedIds: params.actions
          .filter((a) => a.kind === "invalidate")
          .map((a) => (a as { factId: string }).factId),
      };
    }),
    countMessages: vi.fn(async () => state.totalMessages),
    listMessagesRange: vi.fn(async (params: Parameters<CustomerFactDeps["listMessagesRange"]>[0]) =>
      state.messages.slice(params.offset, params.offset + params.limit)),
    getWatermark: vi.fn(async () => state.watermark),
    setWatermark: vi.fn(async (params: Parameters<CustomerFactDeps["setWatermark"]>[0]) => {
      state.watermark = params.extractedMessageCount;
    }),
    extractor: deterministicFactExtractor,
    now: () => NOW,
    ...overrides,
  };
  return { deps, state };
}

const segment: MemoryMessage[] = [
  { direction: "INBOUND", textContent: "دايمًا بروح فرع حي السلام" },
  { direction: "OUTBOUND", textContent: "تمام، مستنينك" },
  { direction: "INBOUND", textContent: "الحلاق المفضل ليا كريم" },
  { direction: "OUTBOUND", textContent: "حاضر" },
  { direction: "INBOUND", textContent: "كلمني باختصار لو سمحت" },
  { direction: "OUTBOUND", textContent: "تمام" },
];

describe("customer fact port: load for reply", () => {
  it("renders a budgeted block from active facts, null when none injectable", async () => {
    const { deps, state } = fakeDeps();
    const port = createCustomerFactPort(deps);
    expect(await port.loadBlockForReply(SCOPE)).toBeNull();
    state.activeFacts = [fact({ value: "حي السلام" })];
    const block = await port.loadBlockForReply(SCOPE);
    expect(block).toContain("الفرع المفضل: حي السلام");
    expect(block!.length).toBeLessThanOrEqual(2000);
  });
});

describe("customer fact port: extraction after conversation close", () => {
  it("waits for a full batch, then extracts and advances the watermark", async () => {
    const { deps, state } = fakeDeps();
    state.messages = segment;
    state.totalMessages = FACT_EXTRACTION_BATCH_MESSAGES - 1;
    const port = createCustomerFactPort(deps);

    const early = await port.extractAfterConversationClose({
      ...SCOPE,
      conversationId: "conv-1",
    });
    expect(early.status).toBe("not_due");
    expect(deps.applyPlan).not.toHaveBeenCalled();

    state.totalMessages = FACT_EXTRACTION_BATCH_MESSAGES;
    const result = await port.extractAfterConversationClose({
      ...SCOPE,
      conversationId: "conv-1",
    });
    expect(result.status).toBe("extracted");
    expect(result.inserted).toBe(3);
    expect(state.watermark).toBe(FACT_EXTRACTION_BATCH_MESSAGES);
    expect(
      state.appliedActions.map((a) => a.kind),
    ).toEqual(["insert", "insert", "insert"]);

    // Same segment again: watermark makes it a no-op.
    const again = await port.extractAfterConversationClose({
      ...SCOPE,
      conversationId: "conv-1",
    });
    expect(again.status).toBe("not_due");
  });

  it("force extracts a short pending segment (explicit close)", async () => {
    const { deps, state } = fakeDeps();
    state.messages = segment.slice(0, 2);
    state.totalMessages = 2;
    const port = createCustomerFactPort(deps);
    const result = await port.extractAfterConversationClose({
      ...SCOPE,
      conversationId: "conv-1",
      force: true,
    });
    expect(result.status).toBe("extracted");
    expect(result.inserted).toBe(1);
    expect(state.watermark).toBe(2);
  });

  it("correction supersedes through the service with provenance", async () => {
    const { deps, state } = fakeDeps();
    state.activeFacts = [fact({})];
    state.messages = segment;
    state.totalMessages = segment.length;
    const port = createCustomerFactPort(deps);
    const result = await port.extractAfterConversationClose({
      ...SCOPE,
      conversationId: "conv-9",
    });
    expect(result.superseded).toBe(1);
    const applyCall = vi.mocked(deps.applyPlan).mock.calls[0]![0];
    expect(applyCall.source).toBe("CONVERSATION");
    expect(applyCall.sourceConversationId).toBe("conv-9");
  });

  it("falls back to the deterministic extractor when the model fails", async () => {
    const { deps, state } = fakeDeps({
      extractor: {
        async extract() {
          throw new Error("gemini down");
        },
      },
    });
    state.messages = segment;
    state.totalMessages = segment.length;
    const port = createCustomerFactPort(deps);
    const result = await port.extractAfterConversationClose({
      ...SCOPE,
      conversationId: "conv-1",
    });
    expect(result.status).toBe("fallback_extracted");
    expect(result.inserted).toBe(3);
    expect(state.watermark).toBe(segment.length);
  });

  it("re-validates extractor output: sensitive ops never reach the plan", async () => {
    const { deps, state } = fakeDeps({
      extractor: {
        async extract() {
          return [
            { op: "ADD" as const, factType: "PREFERRED_BRANCH" as const, value: "4111 1111 1111 1111", confidence: 0.95 },
            { op: "ADD" as const, factType: "PREFERRED_BRANCH" as const, value: "حي السلام", confidence: 0.95 },
          ];
        },
      },
    });
    state.messages = segment;
    state.totalMessages = segment.length;
    const port = createCustomerFactPort(deps);
    const result = await port.extractAfterConversationClose({
      ...SCOPE,
      conversationId: "conv-1",
    });
    expect(result.rejected).toBe(1);
    expect(result.inserted).toBe(1);
    expect(JSON.stringify(state.appliedActions)).not.toContain("4111");
  });
});

describe("forget customer memory (explicit privacy erasure)", () => {
  it("hard-deletes facts, watermark, summaries and gap events, tenant-scoped", async () => {
    const statements: string[] = [];
    const counts = [5, 1, 2, 3];
    let countIndex = 0;
    const deps: CustomerFactDbDeps = {
      query: vi.fn(async () => ({ recordset: [], rowsAffected: [0] })),
      runTransaction: (async (fn: (trx: unknown) => Promise<unknown>) => {
        const trx = {
          query: async (text: string) => {
            statements.push(text);
            return { recordset: [{ Total: counts[countIndex++] ?? 0 }], rowsAffected: [1] };
          },
          execute: async (text: string) => {
            statements.push(text);
            return 1;
          },
        };
        return fn(trx);
      }) as never,
    };
    const result = await forgetCustomerMemory(SCOPE, deps);
    expect(result).toEqual({
      factsDeleted: 5,
      extractionStatesDeleted: 1,
      conversationMemoriesDeleted: 2,
      gapEventsDeleted: 3,
    });
    const all = statements.join("\n");
    expect(all).toContain("DELETE FROM dbo.TblCustomerFact");
    expect(all).toContain("DELETE FROM dbo.TblCustomerFactExtractionState");
    expect(all).toContain("DELETE FROM dbo.TblConversationMemory");
    expect(all).toContain("DELETE FROM dbo.TblKnowledgeGapEvent");
    // Self-FK unlink before the hard delete, everything tenant+contact scoped.
    expect(all.indexOf("SET SupersededByID = NULL"))
      .toBeLessThan(all.indexOf("DELETE FROM dbo.TblCustomerFact"));
    expect(all).toContain("BusinessID = @businessId AND ContactID = @contactId");
    // Knowledge embeddings are per knowledge item, never per customer:
    // nothing customer-linked exists there to delete.
    expect(all).not.toContain("TblKnowledgeEmbedding");
  });
});
