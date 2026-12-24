import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  deterministicExtractFactOps,
  factRankingScore,
  formatCustomerFactsBlock,
  isCustomerFactMemoryEnabled,
  MAX_CUSTOMER_FACT_BLOCK_CHARS,
  parseExtractionOpsText,
  planFactOps,
  screenFactValue,
  selectInjectableFacts,
  validateExtractionOps,
  type CustomerFact,
} from "@/modules/ai/customer-facts";
import { buildSystemPrompt, buildUserPrompt } from "@/modules/ai/provider";

const NOW = new Date("2026-12-23T12:00:00.000Z");

function fact(partial: Partial<CustomerFact>): CustomerFact {
  return {
    id: "fact-1",
    businessId: "business-1",
    contactId: "contact-1",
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

describe("sensitive fact screening", () => {
  it("rejects health, financial, religious, political facts", () => {
    for (const value of [
      "عنده سكري",
      "حساسية من الصبغة",
      "راتبه الشهري كبير",
      "عليه دين للبنك",
      "مسلم وبيصلي الجمعة",
      "عضو في حزب سياسي",
    ]) {
      expect(screenFactValue(value).ok, value).toBe(false);
    }
  });

  it("rejects cards, passwords, codes, phones and long digit runs", () => {
    for (const value of [
      "4111 1111 1111 1111",
      "باسورد العميل كذا",
      "كود التحقق 123456",
      "رقمه 01000000000",
      "الرقم القومي 12345678901234",
      "email@example.com",
    ]) {
      expect(screenFactValue(value).ok, value).toBe(false);
    }
  });

  it("allows operational preferences and short promise numbers", () => {
    expect(screenFactValue("حي السلام")).toEqual({ ok: true, value: "حي السلام" });
    expect(screenFactValue("خصم خاص 20% المرة الجاية").ok).toBe(true);
    expect(screenFactValue("يفضل ردودًا قصيرة مختصرة").ok).toBe(true);
    // مدينة must not trip the financial دين pattern.
    expect(screenFactValue("ساكن في مدينة النموذج").ok).toBe(true);
  });
});

describe("extraction op validation", () => {
  it("enforces the fact-type allowlist and confidence floor", () => {
    const { ops, rejected } = validateExtractionOps([
      { op: "ADD", factType: "HEALTH_CONDITION", value: "سكري", confidence: 0.95 },
      { op: "ADD", factType: "PREFERRED_BRANCH", value: "حي السلام", confidence: 0.3 },
      { op: "ADD", factType: "PREFERRED_BRANCH", value: "حي السلام", confidence: 0.9 },
      { op: "NOOP", factType: "PREFERRED_BRANCH" },
      { op: "DELETE", factType: "PREFERRED_BRANCH" },
    ]);
    expect(ops).toHaveLength(1);
    expect(rejected.map((r) => r.reason)).toEqual([
      "fact_type_not_allowlisted",
      "low_confidence",
      "delete_without_target",
    ]);
  });

  it("parses fenced model JSON and rejects sensitive values inside it", () => {
    const { ops, rejected } = parseExtractionOpsText(
      "```json\n[{\"op\":\"ADD\",\"factType\":\"PREFERRED_BARBER\",\"value\":\"كريم\",\"confidence\":0.9},"
      + "{\"op\":\"ADD\",\"factType\":\"COMMUNICATION_STYLE\",\"value\":\"كلمة السر كذا\",\"confidence\":0.9}]\n```",
    );
    expect(ops).toHaveLength(1);
    expect(ops[0]?.value).toBe("كريم");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatch(/^sensitive:/);
  });

  it("caps ops per extraction", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({
      op: "ADD",
      factType: "COMPLAINT_RESOLUTION",
      value: `شكوى رقم ${i} وحلها`,
      confidence: 0.9,
    }));
    expect(validateExtractionOps(many).ops).toHaveLength(10);
  });
});

describe("fact op planning (temporal invalidation, never silent deletion)", () => {
  it("ADD on a singleton supersedes the old value instead of deleting it", () => {
    const actions = planFactOps({
      activeFacts: [fact({})],
      ops: [{ op: "ADD", factType: "PREFERRED_BRANCH", value: "حي السلام", confidence: 0.9 }],
      now: NOW,
    });
    expect(actions).toEqual([{
      kind: "supersede",
      oldFactId: "fact-1",
      factType: "PREFERRED_BRANCH",
      value: "حي السلام",
      confidence: 0.9,
    }]);
  });

  it("ADD of the already-active value is a NOOP (no duplicates)", () => {
    const actions = planFactOps({
      activeFacts: [fact({ value: "حي السلام" })],
      ops: [{ op: "ADD", factType: "PREFERRED_BRANCH", value: "حي السلام", confidence: 0.9 }],
      now: NOW,
    });
    expect(actions).toEqual([
      { kind: "noop", factType: "PREFERRED_BRANCH", reason: "already_active" },
    ]);
  });

  it("UPDATE targets by id; DELETE invalidates without a replacement", () => {
    const active = [
      fact({ id: "f-branch" }),
      fact({ id: "f-barber", factType: "PREFERRED_BARBER", value: "كريم" }),
    ];
    const actions = planFactOps({
      activeFacts: active,
      ops: [
        { op: "UPDATE", factType: "PREFERRED_BARBER", value: "سامي", targetFactId: "f-barber", confidence: 0.9 },
        { op: "DELETE", factType: "PREFERRED_BRANCH", targetFactId: "f-branch", confidence: 0.9 },
      ],
      now: NOW,
    });
    expect(actions[0]).toMatchObject({ kind: "supersede", oldFactId: "f-barber", value: "سامي" });
    expect(actions[1]).toEqual({
      kind: "invalidate",
      factId: "f-branch",
      factType: "PREFERRED_BRANCH",
    });
  });

  it("multi-value types accumulate; identical values dedupe", () => {
    const active = [
      fact({ id: "p1", factType: "STANDING_PROMISE", value: "خصم خاص المرة الجاية" }),
    ];
    const actions = planFactOps({
      activeFacts: active,
      ops: [
        { op: "ADD", factType: "STANDING_PROMISE", value: "خصم خاص المرة الجاية", confidence: 0.7 },
        { op: "ADD", factType: "STANDING_PROMISE", value: "تنظيف بشرة مجاني مع القص", confidence: 0.7 },
      ],
      now: NOW,
    });
    expect(actions.map((a) => a.kind)).toEqual(["noop", "insert"]);
  });

  it("add-then-forget in one batch still closes the superseded fact", () => {
    const actions = planFactOps({
      activeFacts: [fact({})],
      ops: [
        { op: "ADD", factType: "PREFERRED_BRANCH", value: "حي السلام", confidence: 0.9 },
        { op: "DELETE", factType: "PREFERRED_BRANCH", value: "حي السلام", confidence: 0.9 },
      ],
      now: NOW,
    });
    // Net effect: no branch fact — the old value must not resurrect.
    expect(actions).toEqual([
      { kind: "invalidate", factId: "fact-1", factType: "PREFERRED_BRANCH" },
    ]);
  });

  it("expired facts are not planning targets", () => {
    const expired = fact({ validToUtc: new Date(NOW.getTime() - 1000) });
    const actions = planFactOps({
      activeFacts: [expired],
      ops: [{ op: "ADD", factType: "PREFERRED_BRANCH", value: "حي السلام", confidence: 0.9 }],
      now: NOW,
    });
    expect(actions[0]?.kind).toBe("insert");
  });
});

describe("deterministic extractor (test fake + production fallback)", () => {
  it("extracts branch, barber, usual service, style and promise", () => {
    const ops = deterministicExtractFactOps({
      messages: [
        { direction: "INBOUND", textContent: "أنا قريب من حي السلام ودايمًا بروح فرع حي السلام" },
        { direction: "INBOUND", textContent: "الحلاق المفضل ليا كريم، ودايمًا بعمل قص شعر" },
        { direction: "INBOUND", textContent: "كلمني باختصار لو سمحت" },
        { direction: "OUTBOUND", textContent: "تمام، ليك عندنا خصم خاص ليك المرة الجاية" },
      ],
      activeFacts: [],
    });
    const byType = Object.fromEntries(ops.map((op) => [op.factType, op.value]));
    expect(byType.PREFERRED_BRANCH).toBe("حي السلام");
    expect(byType.PREFERRED_BARBER).toBe("كريم");
    expect(byType.USUAL_SERVICE).toBe("قص شعر");
    expect(byType.COMMUNICATION_STYLE).toContain("مختصرة");
    expect(byType.STANDING_PROMISE).toContain("خصم خاص");
  });

  it("one-off service requests and questions produce no durable facts", () => {
    const ops = deterministicExtractFactOps({
      messages: [
        { direction: "INBOUND", textContent: "عاوز احجز قص شعر بكرة، بتفتحوا امتى؟" },
      ],
      activeFacts: [],
    });
    expect(ops.filter((op) => op.factType === "USUAL_SERVICE")).toEqual([]);
  });

  it("forget requests target the known fact and block re-adding it", () => {
    const ops = deterministicExtractFactOps({
      messages: [{ direction: "INBOUND", textContent: "انسى فرع حي السلام" }],
      activeFacts: [fact({ id: "f1", value: "حي السلام" })],
    });
    expect(ops).toEqual([{
      op: "DELETE",
      factType: "PREFERRED_BRANCH",
      targetFactId: "f1",
      value: "حي السلام",
      confidence: 0.9,
    }]);
  });
});

describe("injection selection, ranking and budget", () => {
  it("excludes low-confidence, expired and sensitive stored facts", () => {
    const selected = selectInjectableFacts([
      fact({ id: "weak", confidence: 0.5 }),
      fact({ id: "expired", validToUtc: new Date(NOW.getTime() - 1) }),
      fact({ id: "sensitive", factType: "COMMUNICATION_STYLE", value: "عنده سكري" }),
      fact({ id: "good", factType: "PREFERRED_BARBER", value: "كريم" }),
    ], NOW);
    expect(selected.map((f) => f.id)).toEqual(["good"]);
  });

  it("ranks by confidence discounted by age", () => {
    const fresh = fact({ id: "fresh", confidence: 0.9, validFromUtc: NOW });
    const stale = fact({
      id: "stale",
      factType: "STANDING_PROMISE",
      value: "وعد قديم",
      confidence: 0.65,
      validFromUtc: new Date(NOW.getTime() - 400 * 86_400_000),
    });
    expect(factRankingScore(fresh, NOW)).toBeGreaterThan(factRankingScore(stale, NOW));
    const block = formatCustomerFactsBlock([stale, fresh], NOW)!;
    expect(block.indexOf("حي النور")).toBeLessThan(block.indexOf("وعد قديم"));
  });

  it("block stays within budget and carries the inform-never-authorize rule", () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      fact({
        id: `c${i}`,
        factType: "COMPLAINT_RESOLUTION",
        value: `شكوى سابقة طويلة نسبيًا رقم ${i} وتم حلها بالاعتذار والتعويض المناسب للعميل`,
        confidence: 0.9,
      }));
    const block = formatCustomerFactsBlock(many, NOW)!;
    expect(block.length).toBeLessThanOrEqual(MAX_CUSTOMER_FACT_BLOCK_CHARS);
    expect(block).toContain("INFORM, NEVER AUTHORIZE");
    expect(block).toContain("never authorizes granting a discount");
  });

  it("promise lines are labelled information-only; empty memory is null", () => {
    const block = formatCustomerFactsBlock([
      fact({ factType: "STANDING_PROMISE", value: "خصم خاص 20% المرة الجاية", confidence: 0.7 }),
    ], NOW)!;
    expect(block).toContain("لا يخوّل منحه");
    expect(formatCustomerFactsBlock([], NOW)).toBeNull();
    expect(formatCustomerFactsBlock([fact({ confidence: 0.5 })], NOW)).toBeNull();
  });

  it("kill switch env disables customer fact memory", () => {
    expect(isCustomerFactMemoryEnabled({})).toBe(true);
    expect(isCustomerFactMemoryEnabled({ CUSTOMER_FACT_MEMORY_ENABLED: "false" })).toBe(false);
  });
});

describe("reply prompt wiring", () => {
  const agent = {
    name: "مساعد",
    roleTitle: "استقبال",
    language: "ar",
    dialect: "egyptian",
    tone: "friendly",
    instructions: "",
  };

  it("system prompt: memory informs, never authorizes", () => {
    const prompt = buildSystemPrompt(agent);
    expect(prompt).toContain("inform but never authorize");
    expect(prompt).toContain("never grant a discount");
  });

  it("user prompt includes the customer memory block only when present", () => {
    const base = {
      businessId: "b",
      conversationId: "c",
      agent,
      knowledge: [],
      recentMessages: [],
    };
    expect(buildUserPrompt(base)).not.toContain("CUSTOMER MEMORY");
    const withFacts = buildUserPrompt({
      ...base,
      customerFactsBlock: "CUSTOMER MEMORY\n- الفرع المفضل: حي السلام",
    });
    expect(withFacts).toContain("الفرع المفضل: حي السلام");
  });
});

describe("migration 120 + deletion contracts", () => {
  const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

  it("migration creates fact + watermark tables with allowlist, checks, FKs, indexes", () => {
    const sql = read("db/migrations/120_customer_fact_memory.sql");
    expect(sql).toContain("CREATE TABLE dbo.TblCustomerFact");
    expect(sql).toContain("CREATE TABLE dbo.TblCustomerFactExtractionState");
    for (const column of [
      "BusinessID", "ContactID", "FactType", "FactValue", "Source",
      "Confidence", "ValidFromUtc", "ValidToUtc", "SupersededByID",
      "CreatedAtUtc", "SourceConversationID",
    ]) {
      expect(sql, column).toContain(column);
    }
    expect(sql).toContain("CK_TblCustomerFact_FactType");
    expect(sql).toContain("N'PREFERRED_BRANCH'");
    expect(sql).toContain("N'STANDING_PROMISE'");
    expect(sql).toContain("REFERENCES dbo.TblContact (ContactID)");
    expect(sql).toContain("REFERENCES dbo.TblCustomerFact (CustomerFactID)");
    expect(sql).toContain("IX_TblCustomerFact_Business_Contact_Active");
    expect(sql).toContain("NOT applied by this change");
  });

  it("repository SQL is tenant-filtered and privacy-gated", () => {
    const repo = read("src/modules/ai/customer-fact-repository.ts");
    expect(repo).toContain("VwPrivacyVisibleConversation");
    expect(repo).toContain("f.BusinessID = @businessId AND f.ContactID = @contactId");
    expect(repo).toContain("ValidToUtc IS NULL");
    expect(repo).toContain("SupersededByID = @newFactId");
    // Forget path hard-deletes facts, watermark and conversation summaries.
    expect(repo).toContain("DELETE FROM dbo.TblCustomerFact");
    expect(repo).toContain("DELETE FROM dbo.TblCustomerFactExtractionState");
    expect(repo).toContain("DELETE FROM dbo.TblConversationMemory");
  });

  it("privacy purge and workspace reset hard-delete derived facts", () => {
    const purge = read("src/modules/messaging/privacy-purge-service.ts");
    expect(purge).toContain("DELETE f FROM dbo.TblCustomerFact f");
    expect(purge).toContain("DELETE st FROM dbo.TblCustomerFactExtractionState st");
    const reset = read("src/modules/messaging/workspace-reset-service.ts");
    expect(reset).toContain("DELETE FROM dbo.TblCustomerFact WHERE BusinessID=@businessId");
    expect(reset).toContain(
      "DELETE FROM dbo.TblCustomerFactExtractionState WHERE BusinessID=@businessId",
    );
  });

  it("snapshot schema has no customer-fact field to resurrect", () => {
    const schema = read("src/modules/workspace-snapshot/schema.ts");
    expect(schema).toContain("customer fact memory (M4 TblCustomerFact");
    expect(schema).not.toContain("customerFacts:");
  });
});
