import { describe, expect, it } from "vitest";

import { selectRelevantKnowledge } from "@/modules/ai/knowledge-retrieval";
import {
  filterCurrentlyValidKnowledge,
  isKnowledgeItemCurrentlyValid,
  normalizeAliases,
  parseAliasesJson,
  selectItemsDueForReview,
  serializeAliases,
} from "@/modules/knowledge/validity";
import type { KnowledgeItem } from "@/types/domain";

const NOW = new Date("2026-12-23T12:00:00Z");

function item(
  overrides: Partial<KnowledgeItem> & { knowledgeItemId: string },
): KnowledgeItem {
  return {
    knowledgeBaseId: "00000000-0000-0000-0000-000000000001",
    businessId: "00000000-0000-0000-0000-000000000002",
    category: "CUSTOM",
    title: "معلومة",
    content: "محتوى",
    topicKey: null,
    topicTitle: null,
    isActive: true,
    status: "ACTIVE",
    version: 1,
    supersedesId: null,
    validFromUtc: null,
    validToUtc: null,
    reviewAtUtc: null,
    aliases: [],
    createdAtUtc: new Date("2026-01-01T00:00:00Z"),
    updatedAtUtc: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

describe("isKnowledgeItemCurrentlyValid", () => {
  it("accepts unbounded active items and legacy items without M2 fields", () => {
    expect(isKnowledgeItemCurrentlyValid(item({ knowledgeItemId: "1" }), NOW)).toBe(true);
    const legacy = item({ knowledgeItemId: "2" });
    delete legacy.status;
    delete legacy.validFromUtc;
    delete legacy.validToUtc;
    expect(isKnowledgeItemCurrentlyValid(legacy, NOW)).toBe(true);
  });

  it("rejects expired, not-yet-valid, inactive, superseded and archived items", () => {
    expect(
      isKnowledgeItemCurrentlyValid(
        item({ knowledgeItemId: "1", validToUtc: new Date("2026-12-22T23:59:59Z") }),
        NOW,
      ),
    ).toBe(false);
    expect(
      isKnowledgeItemCurrentlyValid(
        item({ knowledgeItemId: "2", validFromUtc: new Date("2026-12-24T00:00:00Z") }),
        NOW,
      ),
    ).toBe(false);
    expect(
      isKnowledgeItemCurrentlyValid(item({ knowledgeItemId: "3", isActive: false }), NOW),
    ).toBe(false);
    expect(
      isKnowledgeItemCurrentlyValid(item({ knowledgeItemId: "4", status: "SUPERSEDED" }), NOW),
    ).toBe(false);
    expect(
      isKnowledgeItemCurrentlyValid(item({ knowledgeItemId: "5", status: "ARCHIVED" }), NOW),
    ).toBe(false);
  });

  it("treats validity bounds as inclusive", () => {
    expect(
      isKnowledgeItemCurrentlyValid(item({ knowledgeItemId: "1", validFromUtc: NOW }), NOW),
    ).toBe(true);
    expect(
      isKnowledgeItemCurrentlyValid(item({ knowledgeItemId: "2", validToUtc: NOW }), NOW),
    ).toBe(true);
  });
});

describe("filterCurrentlyValidKnowledge", () => {
  it("drops an item superseded by another item even if its status was not flipped", () => {
    const oldPrice = item({ knowledgeItemId: "old", title: "قص شعر ١٥٠" });
    const newPrice = item({
      knowledgeItemId: "new",
      title: "قص شعر ٢٠٠",
      version: 2,
      supersedesId: "old",
    });
    const valid = filterCurrentlyValidKnowledge([oldPrice, newPrice], NOW);
    expect(valid.map((entry) => entry.knowledgeItemId)).toEqual(["new"]);
  });
});

describe("selectRelevantKnowledge validity gate (expired offer trap)", () => {
  const expiredOffer = item({
    knowledgeItemId: "expired-offer",
    title: "عرض خصم ٥٠٪ أول زيارة",
    content: "خصم ٥٠٪ على أول زيارة في فرع كامب شيزار",
    topicKey: "offers",
    topicTitle: "العروض",
    validToUtc: new Date("2026-10-31T23:59:59Z"),
  });
  const currentInfo = item({
    knowledgeItemId: "current",
    title: "مواعيد فرع كامب شيزار",
    content: "فرع كامب شيزار يفتح ١٢ ظهراً",
    topicKey: "offers",
    topicTitle: "العروض",
  });

  it("never returns an expired offer even when it is the best lexical match", () => {
    const selected = selectRelevantKnowledge({
      items: [expiredOffer, currentInfo],
      recentMessages: [
        {
          direction: "INBOUND",
          textContent: "لسه فيه عرض خصم ٥٠٪ أول زيارة؟",
          createdAtUtc: NOW,
        },
      ],
      now: NOW,
    });
    expect(selected.map((entry) => entry.knowledgeItemId)).not.toContain(
      "expired-offer",
    );
  });

  it("never returns an expired offer through topic expansion or fallback", () => {
    const viaTopic = selectRelevantKnowledge({
      items: [expiredOffer, currentInfo],
      recentMessages: [
        {
          direction: "INBOUND",
          textContent: "مواعيد فرع كامب شيزار ايه؟",
          createdAtUtc: NOW,
        },
      ],
      now: NOW,
    });
    expect(viaTopic.map((entry) => entry.knowledgeItemId)).toEqual(["current"]);

    const viaFallback = selectRelevantKnowledge({
      items: [expiredOffer],
      recentMessages: [
        { direction: "INBOUND", textContent: "السلام عليكم", createdAtUtc: NOW },
      ],
      now: NOW,
    });
    expect(viaFallback).toEqual([]);
  });

  it("matches a Franco/Arabic alias in retrieval scoring", () => {
    const haircut = item({
      knowledgeItemId: "haircut",
      title: "Hair Cut",
      content: "Hair Cut — 200 EGP",
      aliases: ["حلاقة", "قص شعر"],
    });
    const other = item({
      knowledgeItemId: "shave",
      title: "Shave",
      content: "Shave — 100 EGP",
    });
    const selected = selectRelevantKnowledge({
      items: [other, haircut],
      recentMessages: [
        {
          direction: "INBOUND",
          textContent: "عاوز حلاقة بكام؟",
          createdAtUtc: NOW,
        },
      ],
      now: NOW,
    });
    expect(selected[0]?.knowledgeItemId).toBe("haircut");
  });
});

describe("selectItemsDueForReview", () => {
  it("lists expiring, expired and review-due items, soonest first", () => {
    const items = [
      item({
        knowledgeItemId: "expiring",
        validToUtc: new Date("2026-12-30T23:59:59Z"),
      }),
      item({
        knowledgeItemId: "expired",
        validToUtc: new Date("2026-12-01T23:59:59Z"),
      }),
      item({
        knowledgeItemId: "review",
        reviewAtUtc: new Date("2026-12-23T09:00:00Z"),
      }),
      item({
        knowledgeItemId: "far",
        validToUtc: new Date("2027-06-01T23:59:59Z"),
      }),
      item({ knowledgeItemId: "permanent" }),
      item({
        knowledgeItemId: "inactive-expiring",
        isActive: false,
        validToUtc: new Date("2026-12-24T23:59:59Z"),
      }),
      item({
        knowledgeItemId: "superseded-expiring",
        status: "SUPERSEDED",
        validToUtc: new Date("2026-12-24T23:59:59Z"),
      }),
    ];

    const due = selectItemsDueForReview({ items, now: NOW, withinDays: 14 });
    expect(due.map((entry) => entry.item.knowledgeItemId)).toEqual([
      "expired",
      "review",
      "expiring",
    ]);
    expect(due[0]?.reasons).toContain("EXPIRED");
    expect(due[1]?.reasons).toContain("REVIEW_DUE");
    expect(due[2]?.reasons).toContain("EXPIRING_SOON");
  });
});

describe("aliases normalization", () => {
  it("trims, dedupes case-insensitively and caps the list", () => {
    expect(normalizeAliases([" حلاقة ", "حلاقة", "Haircut", "haircut", ""])).toEqual([
      "حلاقة",
      "Haircut",
    ]);
    expect(normalizeAliases(undefined)).toEqual([]);
  });

  it("round-trips through AliasesJson and tolerates bad data", () => {
    expect(parseAliasesJson(serializeAliases(["قص", "haircut"]))).toEqual([
      "قص",
      "haircut",
    ]);
    expect(serializeAliases([])).toBeNull();
    expect(parseAliasesJson("not-json")).toEqual([]);
    expect(parseAliasesJson('{"a":1}')).toEqual([]);
    expect(parseAliasesJson(null)).toEqual([]);
  });
});
