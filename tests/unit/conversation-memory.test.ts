import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  buildSummarizerPrompt,
  deterministicSummarize,
  extractSlotsFromMessages,
  formatConversationMemoryBlock,
  isConversationMemoryEnabled,
  MAX_MEMORY_BLOCK_CHARS,
  MAX_SUMMARY_CHARS,
  mergeSlots,
  parseSlotsJson,
  planSummaryRefresh,
  redactNumericFacts,
  sanitizeSummaryText,
  serializeSlots,
  type MemoryMessage,
} from "@/modules/ai/conversation-memory";
import {
  createConversationMemoryPort,
  type ConversationMemoryDeps,
} from "@/modules/ai/conversation-memory-service";
import type { StoredConversationMemory } from "@/modules/ai/conversation-memory-repository";
import { buildSystemPrompt, buildUserPrompt, MAX_HISTORY_MESSAGES } from "@/modules/ai/provider";

const inbound = (textContent: string): MemoryMessage => ({
  direction: "INBOUND",
  textContent,
});
const outbound = (textContent: string): MemoryMessage => ({
  direction: "OUTBOUND",
  textContent,
});

describe("deterministic slots (Arabic patterns, last value wins)", () => {
  it("extracts branch, service, requested time, and name", () => {
    const slots = extractSlotsFromMessages([
      inbound("السلام عليكم، اسمي أحمد سامي"),
      inbound("عاوز احجز قص شعر في فرع جليم بكرة الساعة 5 مساء"),
    ]);
    expect(slots.branch).toBe("جليم");
    expect(slots.service).toBe("قص شعر");
    expect(slots.requestedTime).toContain("بكرة");
    expect(slots.requestedTime).toContain("5");
    expect(slots.customerName).toBe("احمد سامي");
  });

  it("supports two-word branches and Arabic-Indic digits in the time slot", () => {
    const slots = extractSlotsFromMessages([
      inbound("هاجي فرع كامب شيزار يوم السبت الساعة ٧ مساء عشان صبغة"),
    ]);
    expect(slots.branch).toBe("كامب شيزار");
    expect(slots.service).toBe("صبغة");
    expect(slots.requestedTime).toContain("السبت");
    expect(slots.requestedTime).toContain("7");
  });

  it("correction wins across messages and within one message", () => {
    const across = extractSlotsFromMessages([
      inbound("عاوز قص شعر في فرع جليم بكرة الساعة 5"),
      inbound("لا قصدي فرع سابا باشا، وغيّر الخدمة لذقن، وبعد بكرة الساعة 8"),
    ]);
    expect(across.branch).toBe("سابا باشا");
    expect(across.service).toBe("ذقن");
    expect(across.requestedTime).toContain("بعد بكرة");
    expect(across.requestedTime).toContain("8");

    const within = extractSlotsFromMessages([
      inbound("فرع جليم لا فرع سابا باشا"),
    ]);
    expect(within.branch).toBe("سابا باشا");
  });

  it("ignores outbound mentions and non-specific branch questions", () => {
    const slots = extractSlotsFromMessages([
      outbound("تحب فرع جليم ولا فرع سابا باشا؟ قص شعر الساعة 5؟"),
      inbound("ايه أقرب فرع ليا؟"),
    ]);
    expect(slots.branch).toBeUndefined();
    expect(slots.service).toBeUndefined();
    expect(slots.requestedTime).toBeUndefined();
  });

  it("does not record small-talk days or معاك فلوس as slots", () => {
    const slots = extractSlotsFromMessages([
      inbound("النهاردة عاملين ايه؟ والسبت فاتحين؟ معاك فلوس؟"),
    ]);
    expect(slots.requestedTime).toBeUndefined();
    expect(slots.customerName).toBeUndefined();
    const booked = extractSlotsFromMessages([
      inbound("عاوز احجز يوم السبت"),
    ]);
    expect(booked.requestedTime).toContain("السبت");
  });

  it("mergeSlots lets recent corrections override stored slots", () => {
    const merged = mergeSlots(
      { branch: "جليم", service: "قص شعر" },
      { branch: "سابا باشا" },
    );
    expect(merged).toEqual({ branch: "سابا باشا", service: "قص شعر" });
  });

  it("slots JSON round-trips and strips digits outside requestedTime", () => {
    const json = serializeSlots({
      branch: "جليم 2",
      service: "قص شعر",
      requestedTime: "بكرة الساعة ٥",
      customerName: "أحمد",
    });
    const parsed = parseSlotsJson(json);
    expect(parsed.branch).toBe("جليم");
    expect(parsed.requestedTime).toContain("5");
    expect(parseSlotsJson("not json")).toEqual({});
    expect(parseSlotsJson(null)).toEqual({});
  });
});

describe("numeric-fact protection", () => {
  it("redacts digit amounts, times, percents, and phones", () => {
    const out = redactNumericFacts(
      "قص الشعر بـ200 جنيه الساعة 5:30 وخصم 50% ورقمه 01001234567",
    );
    expect(out).not.toMatch(/[0-9٠-٩]/);
    expect(out).toContain("قص الشعر");
  });

  it("redacts Arabic-Indic digits and spelled-out currency/time", () => {
    const out = redactNumericFacts("السعر ٢٠٠ جنيه، خمسمية جنيه، الساعة خمسة");
    expect(out).not.toContain("٢٠٠");
    expect(out).not.toContain("خمسمية جنيه");
    expect(out).not.toContain("الساعة خمسة");
  });

  it("sanitizeSummaryText enforces structure, redaction, and the char cap", () => {
    const out = sanitizeSummaryText(
      "طلب العميل: قص شعر بـ200 جنيه\nما تقرر: حجز الساعة 5\nالمفتوح: تأكيد الموعد",
    );
    expect(out).toContain("طلب العميل:");
    expect(out).toContain("ما تقرر:");
    expect(out).toContain("المفتوح:");
    expect(out).not.toMatch(/[0-9]/);
    expect(sanitizeSummaryText("أ".repeat(5_000)).length).toBeLessThanOrEqual(
      MAX_SUMMARY_CHARS,
    );
    // Unstructured output is wrapped, never trusted as decided/open.
    const wrapped = sanitizeSummaryText("العميل عاوز يحجز");
    expect(wrapped).toContain("طلب العميل: العميل عاوز يحجز");
    expect(wrapped).toContain("ما تقرر: لا شيء مؤكد بعد");
  });

  it("summarizer prompt forbids numbers and demands the three sections", () => {
    const prompt = buildSummarizerPrompt({
      previousSummary: null,
      messages: [inbound("عاوز قص شعر بكرة")],
    });
    expect(prompt.systemInstruction).toContain("NEVER include numbers, prices");
    expect(prompt.systemInstruction).toContain("طلب العميل:");
    expect(prompt.systemInstruction).toContain("ما تقرر:");
    expect(prompt.systemInstruction).toContain("المفتوح:");
    expect(prompt.contents).toContain("Customer: عاوز قص شعر بكرة");
  });
});

describe("deterministic fallback summarizer", () => {
  it("builds a structured summary without inventing a confirmation", () => {
    const out = deterministicSummarize({
      previousSummary: null,
      messages: [
        inbound("عاوز احجز قص شعر في فرع جليم"),
        outbound("تمام، تحب امتى؟"),
        inbound("بكرة ينفع؟"),
      ],
    });
    expect(out).toContain("طلب العميل:");
    expect(out).toContain("قص شعر");
    expect(out).toContain("ما تقرر: لا شيء مؤكد بعد");
    expect(out).toContain("المفتوح:");
    expect(out).toContain("بكرة ينفع؟");
  });

  it("only records decided items from explicit confirmation wording", () => {
    const out = deterministicSummarize({
      previousSummary: null,
      messages: [
        inbound("احجزلي بكرة"),
        outbound("تم تأكيد حجزك، هنستناك"),
      ],
    });
    expect(out).toContain("ما تقرر:");
    expect(out).toContain("تم تأكيد حجزك");
  });

  it("rolls the previous summary forward", () => {
    const first = deterministicSummarize({
      previousSummary: null,
      messages: [inbound("عاوز قص شعر")],
    });
    const second = deterministicSummarize({
      previousSummary: first,
      messages: [inbound("وفي فرع جليم لو سمحت")],
    });
    expect(second).toContain("قص شعر");
    expect(second).toContain("جليم");
  });
});

describe("refresh planning", () => {
  it("is not due inside the verbatim history window", () => {
    expect(
      planSummaryRefresh({
        totalMessages: MAX_HISTORY_MESSAGES,
        summarizedMessageCount: 0,
        historyWindowMessages: MAX_HISTORY_MESSAGES,
      }).due,
    ).toBe(false);
  });

  it("first fold is due as soon as messages age out", () => {
    const plan = planSummaryRefresh({
      totalMessages: MAX_HISTORY_MESSAGES + 3,
      summarizedMessageCount: 0,
      historyWindowMessages: MAX_HISTORY_MESSAGES,
    });
    expect(plan).toEqual({ due: true, foldFrom: 0, foldTo: 3 });
  });

  it("later folds batch and cap per refresh", () => {
    expect(
      planSummaryRefresh({
        totalMessages: MAX_HISTORY_MESSAGES + 12,
        summarizedMessageCount: 10,
        historyWindowMessages: MAX_HISTORY_MESSAGES,
      }).due,
    ).toBe(false);
    const big = planSummaryRefresh({
      totalMessages: 500,
      summarizedMessageCount: 0,
      historyWindowMessages: MAX_HISTORY_MESSAGES,
    });
    expect(big.due).toBe(true);
    expect(big.foldTo - big.foldFrom).toBe(60);
  });
});

function storedMemory(
  overrides: Partial<StoredConversationMemory> = {},
): StoredConversationMemory {
  return {
    businessId: "b",
    conversationId: "c",
    summaryText:
      "طلب العميل: قص شعر في فرع جليم\nما تقرر: لا شيء مؤكد بعد\nالمفتوح: تأكيد الموعد",
    summarizedMessageCount: 10,
    slots: { branch: "جليم", service: "قص شعر" },
    createdAtUtc: new Date(),
    updatedAtUtc: new Date(),
    ...overrides,
  };
}

function fakeDeps(
  overrides: Partial<ConversationMemoryDeps> = {},
): ConversationMemoryDeps & {
  upserts: Array<Parameters<ConversationMemoryDeps["upsertMemory"]>[0]>;
} {
  const upserts: Array<Parameters<ConversationMemoryDeps["upsertMemory"]>[0]> = [];
  return {
    upserts,
    getMemory: vi.fn(async () => storedMemory()),
    upsertMemory: vi.fn(async (params) => {
      upserts.push(params);
    }),
    countMessages: vi.fn(async () => MAX_HISTORY_MESSAGES + 20),
    listMessagesRange: vi.fn(async ({ offset, limit }) =>
      Array.from({ length: limit }, (_, i) =>
        inbound(`رسالة ${offset + i} عاوز قص شعر في فرع سابا باشا`),
      ),
    ),
    summarizer: {
      summarize: vi.fn(
        async () =>
          "طلب العميل: قص شعر بـ200 جنيه\nما تقرر: لا شيء مؤكد بعد\nالمفتوح: الموعد",
      ),
    },
    ...overrides,
  };
}

describe("memory service (injectable deps, no keys/DB)", () => {
  it("load returns null with no stored summary (short-thread baseline)", async () => {
    const port = createConversationMemoryPort(
      fakeDeps({ getMemory: vi.fn(async () => null) }),
    );
    await expect(
      port.loadForReply({
        businessId: "b",
        conversationId: "c",
        recentMessages: [inbound("فرع جليم")],
      }),
    ).resolves.toBeNull();
  });

  it("load applies recent corrections over stored slots", async () => {
    const port = createConversationMemoryPort(fakeDeps());
    const loaded = await port.loadForReply({
      businessId: "b",
      conversationId: "c",
      recentMessages: [inbound("لا، فرع سابا باشا بدل جليم")],
    });
    expect(loaded?.slots.branch).toBe("سابا باشا");
    expect(loaded?.slots.service).toBe("قص شعر");
    expect(loaded?.summaryText).toContain("طلب العميل:");
  });

  it("refresh folds aged-out messages, redacts, and stores slots separately", async () => {
    const deps = fakeDeps();
    const port = createConversationMemoryPort(deps);
    const result = await port.refreshIfDue({
      businessId: "b",
      conversationId: "c",
      historyWindowMessages: MAX_HISTORY_MESSAGES,
    });
    expect(result.status).toBe("updated");
    expect(deps.listMessagesRange).toHaveBeenCalledWith(
      expect.objectContaining({ offset: 10, limit: 10 }),
    );
    expect(deps.upserts).toHaveLength(1);
    expect(deps.upserts[0]!.summarizedMessageCount).toBe(20);
    expect(deps.upserts[0]!.summaryText).not.toMatch(/[0-9]/);
    expect(deps.upserts[0]!.slots.branch).toBe("سابا باشا");
  });

  it("refresh is a no-op when not due (no summarizer call)", async () => {
    const deps = fakeDeps({
      countMessages: vi.fn(async () => MAX_HISTORY_MESSAGES + 12),
    });
    const port = createConversationMemoryPort(deps);
    const result = await port.refreshIfDue({
      businessId: "b",
      conversationId: "c",
      historyWindowMessages: MAX_HISTORY_MESSAGES,
    });
    expect(result.status).toBe("not_due");
    expect(deps.summarizer.summarize).not.toHaveBeenCalled();
    expect(deps.upserts).toHaveLength(0);
  });

  it("summarizer failure falls back to deterministic and still advances", async () => {
    const deps = fakeDeps({
      summarizer: {
        summarize: vi.fn(async () => {
          throw new Error("GEMINI_FAILED");
        }),
      },
    });
    const port = createConversationMemoryPort(deps);
    const result = await port.refreshIfDue({
      businessId: "b",
      conversationId: "c",
      historyWindowMessages: MAX_HISTORY_MESSAGES,
    });
    expect(result.status).toBe("fallback_updated");
    expect(deps.upserts).toHaveLength(1);
    expect(deps.upserts[0]!.summaryText).toContain("طلب العميل:");
    expect(deps.upserts[0]!.summaryText).not.toMatch(/[0-9]/);
  });
});

describe("reply-context injection", () => {
  const agent = {
    name: "نورا",
    roleTitle: "استقبال",
    language: "ar",
    dialect: "egyptian",
    tone: "ودود",
    instructions: null,
  };
  const baseRequest = {
    businessId: "b",
    conversationId: "c",
    agent,
    knowledge: [],
    recentMessages: [
      {
        direction: "INBOUND" as const,
        textContent: "تمام كده؟",
        createdAtUtc: new Date(),
        messageId: "m1",
      },
    ],
  };

  it("injects memory before recent messages, within the fixed budget", () => {
    const prompt = buildUserPrompt({
      ...baseRequest,
      conversationMemory: {
        summaryText: `طلب العميل: ${"قص شعر ".repeat(400)}\nما تقرر: لا شيء مؤكد بعد\nالمفتوح: الموعد`,
        slots: { branch: "جليم", requestedTime: "بكرة الساعة 5" },
      },
    });
    const memoryIndex = prompt.indexOf("CONVERSATION MEMORY");
    const recentIndex = prompt.indexOf("RECENT CONVERSATION");
    expect(memoryIndex).toBeGreaterThan(-1);
    expect(memoryIndex).toBeLessThan(recentIndex);
    expect(prompt).toContain("تفضيل غير مؤكد، ليس حجزًا");
    const block = formatConversationMemoryBlock({
      summaryText: "طلب العميل: " + "أ".repeat(5_000),
      slots: { branch: "جليم" },
    });
    expect(block.length).toBeLessThanOrEqual(MAX_MEMORY_BLOCK_CHARS);
  });

  it("re-redacts stored summary numbers at injection time", () => {
    const block = formatConversationMemoryBlock({
      summaryText:
        "طلب العميل: قص بـ200 جنيه\nما تقرر: الساعة 5\nالمفتوح: لا شيء",
      slots: {},
    });
    expect(block).not.toContain("200");
    expect(block).not.toContain("الساعة 5");
    expect(block).toContain("UNVERIFIED CONTEXT ONLY");
  });

  it("system prompt forbids taking facts from summary/slots", () => {
    const system = buildSystemPrompt(agent);
    expect(system).toContain(
      "Never take prices, numbers, dates, times, or availability from them",
    );
    expect(system).toContain("not a confirmed booking");
  });

  it("no memory means no memory block in the prompt", () => {
    expect(buildUserPrompt(baseRequest)).not.toContain("CONVERSATION MEMORY");
    expect(
      buildUserPrompt({ ...baseRequest, conversationMemory: null }),
    ).not.toContain("CONVERSATION MEMORY");
  });

  it("kill switch env disables memory", () => {
    expect(isConversationMemoryEnabled({})).toBe(true);
    expect(
      isConversationMemoryEnabled({ CONVERSATION_MEMORY_ENABLED: "false" }),
    ).toBe(false);
  });
});

describe("migration 117 + privacy deletion contracts", () => {
  const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

  it("migration creates TblConversationMemory with count, slots, checks, FKs", () => {
    const sql = read("db/migrations/117_conversation_memory_summary.sql");
    expect(sql).toContain("CREATE TABLE dbo.TblConversationMemory");
    expect(sql).toContain("SummaryText NVARCHAR(1200) NOT NULL");
    expect(sql).toContain("SummarizedMessageCount INT NOT NULL");
    expect(sql).toContain("SlotsJson NVARCHAR(1000) NOT NULL");
    expect(sql).toContain("UpdatedAtUtc DATETIME2 NOT NULL");
    expect(sql).toContain("ISJSON(SlotsJson) = 1");
    expect(sql).toContain("REFERENCES dbo.TblConversation (ConversationID)");
    expect(sql).toContain("PRIMARY KEY (BusinessID, ConversationID)");
  });

  it("repository reads are privacy-gated and upsert is monotonic", () => {
    const repo = read("src/modules/ai/conversation-memory-repository.ts");
    expect(repo).toContain("VwPrivacyVisibleConversation");
    expect(repo).toContain("VwPrivacyAiEligibleMessage");
    expect(repo).toContain(
      "@summarizedMessageCount >= target.SummarizedMessageCount",
    );
  });

  it("privacy purge and workspace reset delete derived memory", () => {
    expect(read("src/modules/messaging/privacy-purge-service.ts")).toContain(
      "DELETE mem FROM dbo.TblConversationMemory",
    );
    expect(read("src/modules/messaging/workspace-reset-service.ts")).toContain(
      "DELETE FROM dbo.TblConversationMemory WHERE BusinessID=@businessId",
    );
  });
});
