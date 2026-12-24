import { describe, expect, it, vi } from "vitest";

import type { CustomerFact } from "@/modules/ai/customer-facts";
import {
  applyConsolidationPlanToFacts,
  buildConsolidationReflection,
  planMemoryConsolidation,
} from "@/modules/ai/memory-consolidation";
import {
  runMemoryConsolidationForBusiness,
  runNightlyMemoryConsolidation,
  type ConsolidationDeps,
} from "@/modules/ai/memory-consolidation-service";
import { buildOwnerWeeklyReport } from "@/modules/ai/owner-report";

const NOW = new Date("2026-12-23T02:00:00.000Z");
const DAY = 86_400_000;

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
    validFromUtc: new Date(NOW.getTime() - 10 * DAY),
    validToUtc: null,
    supersededById: null,
    createdAtUtc: new Date(NOW.getTime() - 10 * DAY),
    ...partial,
  };
}

describe("planMemoryConsolidation", () => {
  it("merges exact duplicates (normalized) into the strongest copy", () => {
    const plan = planMemoryConsolidation({
      now: NOW,
      facts: [
        fact({ id: "a", value: "جليم", confidence: 0.7 }),
        fact({ id: "b", value: "جليم ", confidence: 0.95 }),
        fact({ id: "c", value: "جليم", confidence: 0.8 }),
      ],
    });
    expect(plan.stats.duplicatesClosed).toBe(2);
    expect(plan.stats.kept).toBe(1);
    expect(plan.actions.every((x) => x.supersededById === "b")).toBe(true);
  });

  it("contradiction: newest wins when confidence is close", () => {
    const plan = planMemoryConsolidation({
      now: NOW,
      facts: [
        fact({ id: "old", value: "جليم", confidence: 0.9, validFromUtc: new Date(NOW.getTime() - 30 * DAY) }),
        fact({ id: "new", value: "سموحة", confidence: 0.85, validFromUtc: new Date(NOW.getTime() - DAY) }),
      ],
    });
    expect(plan.actions).toEqual([
      expect.objectContaining({ factId: "old", reason: "contradiction", supersededById: "new" }),
    ]);
  });

  it("contradiction: a >=0.15 confidence lead beats recency", () => {
    const plan = planMemoryConsolidation({
      now: NOW,
      facts: [
        fact({ id: "sure", value: "جليم", confidence: 0.95, validFromUtc: new Date(NOW.getTime() - 30 * DAY) }),
        fact({ id: "guess", value: "سموحة", confidence: 0.65, validFromUtc: new Date(NOW.getTime() - DAY) }),
      ],
    });
    expect(plan.actions[0]).toMatchObject({ factId: "guess", supersededById: "sure" });
  });

  it("contradiction: owner edit always wins over learned facts", () => {
    const plan = planMemoryConsolidation({
      now: NOW,
      facts: [
        fact({ id: "owner", value: "جليم", source: "OWNER_EDIT", confidence: 0.6, validFromUtc: new Date(NOW.getTime() - 90 * DAY) }),
        fact({ id: "learned", value: "سموحة", confidence: 0.99, validFromUtc: new Date(NOW.getTime() - DAY) }),
      ],
    });
    expect(plan.actions[0]).toMatchObject({ factId: "learned", supersededById: "owner" });
  });

  it("multi-value types keep distinct values, merge only duplicates", () => {
    const plan = planMemoryConsolidation({
      now: NOW,
      facts: [
        fact({ id: "p1", factType: "STANDING_PROMISE", value: "خصم خاص المرة الجاية" }),
        fact({ id: "p2", factType: "STANDING_PROMISE", value: "مشروب مجاني مع القص" }),
        fact({ id: "p3", factType: "STANDING_PROMISE", value: "خصم خاص المرة الجاية", confidence: 0.6 }),
      ],
    });
    expect(plan.stats.kept).toBe(2);
    expect(plan.actions).toEqual([
      expect.objectContaining({ factId: "p3", reason: "duplicate", supersededById: "p1" }),
    ]);
  });

  it("expires learned facts past TTL at the TTL instant; owner edits exempt", () => {
    const promiseFrom = new Date(NOW.getTime() - 100 * DAY); // TTL 90d
    const plan = planMemoryConsolidation({
      now: NOW,
      facts: [
        fact({ id: "promise", factType: "STANDING_PROMISE", value: "خصم خاص", validFromUtc: promiseFrom }),
        fact({ id: "owner-old", source: "OWNER_EDIT", validFromUtc: new Date(NOW.getTime() - 800 * DAY) }),
        fact({ id: "fresh", factType: "PREFERRED_BARBER", value: "أحمد", validFromUtc: new Date(NOW.getTime() - DAY) }),
      ],
    });
    expect(plan.stats.expiredClosed).toBe(1);
    expect(plan.actions[0]).toMatchObject({ factId: "promise", reason: "expired", supersededById: null });
    expect(plan.actions[0]!.validToUtc.getTime()).toBe(promiseFrom.getTime() + 90 * DAY);
    expect(plan.stats.kept).toBe(2);
  });

  it("closes corrupt rows and never lets them win", () => {
    const plan = planMemoryConsolidation({
      now: NOW,
      facts: [
        fact({ id: "nan", confidence: Number.NaN }),
        fact({ id: "sensitive", value: "كلمة السر هي كذا" }),
        fact({ id: "future", validFromUtc: new Date(NOW.getTime() + 30 * DAY) }),
        fact({ id: "good", value: "سموحة" }),
      ],
    });
    expect(plan.stats.corruptClosed).toBe(3);
    expect(plan.stats.kept).toBe(1);
    expect(plan.actions.map((a) => a.factId).sort()).toEqual(["future", "nan", "sensitive"]);
  });

  it("never crosses contacts", () => {
    const plan = planMemoryConsolidation({
      now: NOW,
      facts: [
        fact({ id: "a", contactId: "c1", value: "جليم" }),
        fact({ id: "b", contactId: "c2", value: "سموحة" }),
      ],
    });
    expect(plan.actions).toEqual([]);
    expect(plan.stats.contacts).toBe(2);
  });

  it("is fully idempotent: re-plan and re-apply after apply change nothing", () => {
    const facts = [
      fact({ id: "a", value: "جليم", confidence: 0.7 }),
      fact({ id: "b", value: "جليم", confidence: 0.95 }),
      fact({ id: "c", value: "سموحة", confidence: 0.9, validFromUtc: new Date(NOW.getTime() - DAY) }),
      fact({ id: "d", factType: "STANDING_PROMISE", value: "خصم", validFromUtc: new Date(NOW.getTime() - 200 * DAY) }),
      fact({ id: "e", factType: "PREFERRED_BARBER", value: "أحمد" }),
    ];
    const plan1 = planMemoryConsolidation({ facts, now: NOW });
    const after1 = applyConsolidationPlanToFacts(facts, plan1.actions);
    // Same plan applied again: no row changes.
    const after2 = applyConsolidationPlanToFacts(after1, plan1.actions);
    expect(after2).toEqual(after1);
    // Re-planning the consolidated set (even a week later): zero actions.
    const plan2 = planMemoryConsolidation({
      facts: after1,
      now: new Date(NOW.getTime() + 7 * DAY),
    });
    expect(plan2.actions).toEqual([]);
    expect(plan2.stats.kept).toBe(plan1.stats.kept);
    // Deterministic: same input, byte-identical plan.
    expect(planMemoryConsolidation({ facts, now: NOW })).toEqual(plan1);
  });
});

describe("runMemoryConsolidationForBusiness", () => {
  function statefulDeps(initial: CustomerFact[]) {
    const state = { facts: initial.map((f) => ({ ...f })) };
    const deps: ConsolidationDeps = {
      listOpenFacts: vi.fn(async () =>
        state.facts.filter((f) => f.validToUtc === null).map((f) => ({ ...f })),
      ),
      applyActions: vi.fn(async (params) => {
        const closedIds: string[] = [];
        const alreadyClosedIds: string[] = [];
        for (const action of params.actions) {
          const row = state.facts.find((f) => f.id === action.factId);
          if (row && row.validToUtc === null) {
            row.validToUtc = action.validToUtc;
            row.supersededById = action.supersededById;
            closedIds.push(action.factId);
          } else {
            alreadyClosedIds.push(action.factId);
          }
        }
        return { closedIds, alreadyClosedIds };
      }),
      now: () => NOW,
    };
    return { state, deps };
  }

  const messy = () => [
    fact({ id: "a", value: "جليم", confidence: 0.7 }),
    fact({ id: "b", value: "جليم", confidence: 0.95 }),
    fact({ id: "c", contactId: "c2", value: "سموحة" }),
    fact({ id: "d", contactId: "c2", value: "سموحة", confidence: 0.6 }),
  ];

  it("dry-run plans without writing", async () => {
    const { state, deps } = statefulDeps(messy());
    const result = await runMemoryConsolidationForBusiness(
      { businessId: "b1", dryRun: true },
      deps,
    );
    expect(result.plannedActions).toBe(2);
    expect(result.closed).toBe(0);
    expect(state.facts.every((f) => f.validToUtc === null)).toBe(true);
  });

  it("apply then immediate re-run is a no-op (nightly idempotency)", async () => {
    const { deps } = statefulDeps(messy());
    const first = await runMemoryConsolidationForBusiness({ businessId: "b1" }, deps);
    expect(first.closed).toBe(2);
    const second = await runMemoryConsolidationForBusiness({ businessId: "b1" }, deps);
    expect(second.plannedActions).toBe(0);
    expect(second.closed).toBe(0);
    expect(second.stats.kept).toBe(2);
  });

  it("restart mid-run: partial apply then re-run converges, no double-close", async () => {
    const { state, deps } = statefulDeps(messy());
    // Simulate a kill after the first contact's transaction committed.
    const realApply = deps.applyActions;
    let calls = 0;
    deps.applyActions = async (params) => {
      calls += 1;
      if (calls === 2) throw new Error("killed");
      return realApply(params);
    };
    const crashed = await runMemoryConsolidationForBusiness({ businessId: "b1" }, deps);
    expect(crashed.failedContacts).toHaveLength(1);
    expect(crashed.closed).toBe(1);

    deps.applyActions = realApply;
    const resumed = await runMemoryConsolidationForBusiness({ businessId: "b1" }, deps);
    expect(resumed.closed).toBe(1);
    expect(resumed.alreadyClosed).toBe(0);
    const open = state.facts.filter((f) => f.validToUtc === null);
    expect(open.map((f) => f.id).sort()).toEqual(["b", "c"]);
    // And a third run still does nothing.
    const third = await runMemoryConsolidationForBusiness({ businessId: "b1" }, deps);
    expect(third.plannedActions).toBe(0);
  });

  it("unavailable tenant (pre-migration) reports instead of throwing", async () => {
    const deps: ConsolidationDeps = {
      listOpenFacts: async () => { throw new Error("invalid object name"); },
      applyActions: async () => ({ closedIds: [], alreadyClosedIds: [] }),
    };
    const result = await runMemoryConsolidationForBusiness({ businessId: "b1" }, deps);
    expect(result.available).toBe(false);
    expect(result.closed).toBe(0);
  });

  it("nightly run continues past a failing tenant", async () => {
    const { deps } = statefulDeps(messy());
    const results = await runNightlyMemoryConsolidation(
      { businessIds: ["bad", "b1"] },
      {
        ...deps,
        listOpenFacts: async (params) => {
          if (params.businessId === "bad") throw new Error("boom");
          return deps.listOpenFacts(params);
        },
      },
    );
    expect(results.map((r) => r.available)).toEqual([false, true]);
    expect(results[1]!.closed).toBe(2);
  });
});

describe("weekly consolidation reflection", () => {
  it("builds Arabic reflection lines with honest split", () => {
    const reflection = buildConsolidationReflection({
      closedThisWeek: 14,
      supersededThisWeek: 11,
      activeFacts: 320,
    });
    expect(reflection.invalidatedThisWeek).toBe(3);
    expect(reflection.lines.join("\n")).toContain("أغلق 14");
    expect(reflection.lines.join("\n")).toContain("320");
  });

  it("appears in the owner weekly report markdown", () => {
    const report = buildOwnerWeeklyReport({
      now: NOW,
      clusters: [],
      complaints: [],
      expiringSoon: [],
      memory: {
        gapEventsThisWeek: 0,
        gapEventsPreviousWeek: 0,
        gapClusters: 0,
        pendingDrafts: 0,
        activeCustomerFacts: 42,
        conversationMemories: 10,
        knowledgeItemsActive: 5,
        knowledgeItemsValidNow: 5,
        knowledgeEmbeddings: 5,
      },
      consolidationClosures: { closed: 6, superseded: 4 },
    });
    expect(report.consolidation?.closedThisWeek).toBe(6);
    expect(report.markdown).toContain("انعكاس توحيد ذاكرة العملاء");
    expect(report.markdown).toContain("أغلق 6");
  });
});
