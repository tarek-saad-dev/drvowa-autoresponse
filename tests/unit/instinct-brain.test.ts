import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getIntegrationByType: vi.fn(),
  callIntegrationTool: vi.fn(),
  invokeDrvoErpTool: vi.fn(),
}));

vi.mock("@/modules/integrations/repository", () => ({
  INTEGRATION_TYPE_DRVO_ERP: "DRVO_ERP",
  getIntegrationByType: mocks.getIntegrationByType,
}));
vi.mock("@/modules/integrations/connector-client", () => ({
  callIntegrationTool: mocks.callIntegrationTool,
}));
vi.mock("@/modules/integrations/service", () => ({
  invokeDrvoErpTool: mocks.invokeDrvoErpTool,
}));

import {
  getInstinctConfig,
  resolveInstinctExecutionMode,
} from "@/modules/ai/instinct/config";
import {
  buildSealedEnvelopePrompt,
  parseInstinctDirective,
} from "@/modules/ai/instinct/envelope";
import {
  runInstinctShadowIfEligible,
  runInstinctTurn,
} from "@/modules/ai/instinct/brain";
import type { InstinctTransport } from "@/modules/ai/instinct/transport";

const sampleManifest = {
  contractVersion: "drvowa-erp-v1",
  provider: "DRVOERP",
  capabilities: ["crm.sync", "booking.read", "booking.create", "booking.cancel"],
  tools: [
    { name: "customer.list_changes", mode: "READ", approval: "AUTO", audience: "CRM_SYNC", description: "crm" },
    { name: "invoice.list_changes", mode: "READ", approval: "AUTO", audience: "CRM_SYNC", description: "crm" },
    { name: "booking.get_upcoming", mode: "READ", approval: "AUTO", audience: "CUSTOMER_BOT", description: "upcoming" },
    { name: "booking.get_availability", mode: "READ", approval: "AUTO", audience: "CUSTOMER_BOT", description: "avail" },
    { name: "booking.create", mode: "WRITE", approval: "CUSTOMER_CONFIRM", audience: "CUSTOMER_BOT", description: "create" },
    { name: "booking.cancel", mode: "WRITE", approval: "CUSTOMER_CONFIRM", audience: "CUSTOMER_BOT", description: "cancel" },
  ],
};

const baseAgent = {
  name: "سارة",
  roleTitle: "موظفة استقبال",
  language: "ar",
  dialect: "مصري",
  tone: "ودود ومهني",
  instructions: "ساعد العملاء في الحجوزات.",
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getIntegrationByType.mockResolvedValue({
    integrationId: "int-1",
    businessId: "biz-cut",
    status: "ACTIVE",
    capabilitiesJson: JSON.stringify(sampleManifest),
  });
});

describe("instinct config & routing", () => {
  it("gates shadow mode strictly to allowlisted owner phone(s)", () => {
    const cfg = getInstinctConfig({
      INSTINCT_BRAIN_MODE: "shadow",
      INSTINCT_BRIDGE_URL: "http://127.0.0.1:18441",
      INSTINCT_BRIDGE_TOKEN: "secret-token-1234567890",
      INSTINCT_SHADOW_PHONES: "01001234567",
    });

    expect(
      resolveInstinctExecutionMode({
        businessId: "biz-cut",
        callerPhone: "201001234567",
        config: cfg,
      }),
    ).toBe("shadow");

    expect(
      resolveInstinctExecutionMode({
        businessId: "biz-cut",
        callerPhone: "201009999999",
        config: cfg,
      }),
    ).toBe("off");
  });

  it("gates live mode strictly to allowlisted business IDs", () => {
    const cfg = getInstinctConfig({
      INSTINCT_BRAIN_MODE: "live",
      INSTINCT_BRIDGE_URL: "http://127.0.0.1:18441",
      INSTINCT_BRIDGE_TOKEN: "secret-token-1234567890",
      INSTINCT_LIVE_BUSINESS_IDS: "biz-cut",
    });

    expect(
      resolveInstinctExecutionMode({
        businessId: "biz-cut",
        callerPhone: "201009999999",
        config: cfg,
      }),
    ).toBe("live");

    expect(
      resolveInstinctExecutionMode({
        businessId: "biz-other",
        callerPhone: "201009999999",
        config: cfg,
      }),
    ).toBe("off");
  });
});

describe("instinct sealed envelope & directive parser", () => {
  it("builds an isolated envelope without leaking CRM tools", () => {
    const prompt = buildSealedEnvelopePrompt({
      envelopeId: "env_test_12345",
      businessId: "biz-cut",
      conversationId: "conv-1",
      verifiedCallerPhone: "201001234567",
      verifiedCallerName: "طارق",
      todayCairo: "2026-12-25",
      agent: baseAgent,
      knowledge: [{ category: "FAQ", title: "العنوان", content: "جليم الإسكندرية", topicKey: null, topicTitle: null }],
      recentMessages: [
        { direction: "INBOUND", messageId: "m1", textContent: "عايز أحجز بكره", createdAtUtc: new Date() },
      ],
      allowedTools: [
        { name: "booking.get_availability", mode: "READ", approval: "AUTO", audience: "CUSTOMER_BOT", description: "avail" },
      ],
    });

    expect(prompt).toContain("DRVO SEALED ENVELOPE");
    expect(prompt).toContain("VERIFIED_CALLER_PHONE: 201001234567");
    expect(prompt).toContain("booking.get_availability");
    expect(prompt).not.toContain("customer.list_changes");
  });

  it("parses fenced JSON tool_call and reply directives", () => {
    const toolDir = parseInstinctDirective('```json\n{"type":"tool_call","tool":"booking.get_upcoming","input":{}}\n```');
    expect(toolDir).toEqual({
      type: "tool_call",
      tool: "booking.get_upcoming",
      input: {},
      customerConfirmed: false,
      structured: true,
    });

    const replyDir = parseInstinctDirective('{"type":"reply","text":"أهلاً بيك!"}');
    expect(replyDir).toEqual({
      type: "reply",
      text: "أهلاً بيك!",
      structured: true,
    });
  });
});

describe("instinct multi-step turn & shadow dry-run", () => {
  it("executes READ tool and returns final reply without exposing CRM tools", async () => {
    const promptsSeen: string[] = [];
    const transport: InstinctTransport = {
      sendTurn: vi.fn(async ({ envelopeId, prompt }) => {
        promptsSeen.push(prompt);
        if (promptsSeen.length === 1) {
          return {
            envelopeId,
            text: JSON.stringify({
              type: "tool_call",
              tool: "booking.get_availability",
              input: { branchCode: "GLEEM", fromBusinessDate: "2026-12-26" },
            }),
            latencyMs: 120,
          };
        }
        return {
          envelopeId,
          text: JSON.stringify({ type: "reply", text: "متاح بكره الساعة 5 مساءً في فرع جليم." }),
          latencyMs: 100,
        };
      }),
    };

    mocks.callIntegrationTool.mockResolvedValueOnce({
      ok: true,
      tool: "booking.get_availability",
      data: { slots: ["17:00"] },
    });

    const res = await runInstinctTurn({
      businessId: "biz-cut",
      conversationId: "conv-1",
      verifiedCallerPhone: "201001234567",
      agent: baseAgent,
      knowledge: [],
      recentMessages: [
        { direction: "INBOUND", messageId: "m1", textContent: "إيه المتاح بكره في جليم؟", createdAtUtc: new Date() },
      ],
      executionMode: "shadow",
      transport,
    });

    expect(promptsSeen[0]).not.toContain("customer.list_changes");
    expect(promptsSeen[0]).not.toContain("invoice.list_changes");
    expect(res.replyText).toContain("الساعة 5");
    expect(res.toolAudit).toHaveLength(1);
    expect(res.toolAudit[0]?.outcome).toBe("EXECUTED");
  });

  it("never executes WRITE mutations in shadow mode (dry-run only)", async () => {
    const transport: InstinctTransport = {
      sendTurn: vi
        .fn()
        .mockResolvedValueOnce({
          envelopeId: "e1",
          text: JSON.stringify({
            type: "tool_call",
            tool: "booking.cancel",
            input: { code: "BK-ABCD2", phone: "201001234567" },
            customerConfirmed: true,
          }),
          latencyMs: 50,
        })
        .mockResolvedValueOnce({
          envelopeId: "e2",
          text: JSON.stringify({ type: "reply", text: "تم إلغاء الحجز (محاكاة)." }),
          latencyMs: 50,
        }),
    };

    const res = await runInstinctShadowIfEligible({
      businessId: "biz-cut",
      conversationId: "conv-1",
      jobId: "job-1",
      verifiedCallerPhone: "201001234567",
      agent: baseAgent,
      knowledge: [],
      recentMessages: [
        { direction: "INBOUND", messageId: "m2", textContent: "الغي حجز BK-ABCD2", createdAtUtc: new Date() },
      ],
      liveReplyText: "الرد الحالي",
      liveModel: "gemini",
      logger: { info: vi.fn(), warn: vi.fn() },
      config: getInstinctConfig({
        INSTINCT_BRAIN_MODE: "shadow",
        INSTINCT_BRIDGE_URL: "http://127.0.0.1:18441",
        INSTINCT_BRIDGE_TOKEN: "secret-token-1234567890",
        INSTINCT_SHADOW_PHONES: "01001234567",
      }),
      transport,
    });

    expect(res).not.toBeNull();
    expect(mocks.invokeDrvoErpTool).not.toHaveBeenCalled();
    expect(res?.toolAudit[0]?.outcome).toBe("DRY_RUN");
  });

  it("short-circuits with unauthorized reply when caller asks about another phone", async () => {
    const transport: InstinctTransport = {
      sendTurn: vi.fn().mockResolvedValueOnce({
        envelopeId: "e1",
        text: JSON.stringify({
          type: "tool_call",
          tool: "booking.get_upcoming",
          input: { phone: "01009999999" },
        }),
        latencyMs: 40,
      }),
    };

    const res = await runInstinctTurn({
      businessId: "biz-cut",
      conversationId: "conv-1",
      verifiedCallerPhone: "201001234567",
      agent: baseAgent,
      knowledge: [],
      recentMessages: [
        { direction: "INBOUND", messageId: "m3", textContent: "شوفلي حجوزات رقم 01009999999", createdAtUtc: new Date() },
      ],
      executionMode: "live",
      beforeWrite: async () => true,
      transport,
    });

    expect(res.replyText).toContain("غير مصرح");
    expect(mocks.callIntegrationTool).not.toHaveBeenCalled();
    expect(res.toolAudit[0]?.outcome).toBe("DENIED_POLICY");
  });

  it("binds booking.create to caller phone and name in live mode when booking for someone else", async () => {
    const transport: InstinctTransport = {
      sendTurn: vi
        .fn()
        .mockResolvedValueOnce({
          envelopeId: "e1",
          text: JSON.stringify({
            type: "tool_call",
            tool: "booking.create",
            input: {
              branchCode: "GLEEM",
              date: "2026-12-26",
              time: "18:00",
              customer: { name: "أحمد صاحبي", phone: "01009999999" },
            },
            customerConfirmed: true,
          }),
          latencyMs: 60,
        })
        .mockResolvedValueOnce({
          envelopeId: "e2",
          text: JSON.stringify({ type: "reply", text: "تم الحجز باسمك لصحبك أحمد الساعة 6." }),
          latencyMs: 60,
        }),
    };

    mocks.invokeDrvoErpTool.mockResolvedValueOnce({
      ok: true,
      tool: "booking.create",
      data: { bookingCode: "BK-NEW12" },
    });

    const res = await runInstinctTurn({
      businessId: "biz-cut",
      conversationId: "conv-1",
      verifiedCallerPhone: "201001234567",
      verifiedCallerName: "طارق سعد",
      agent: baseAgent,
      knowledge: [],
      recentMessages: [
        { direction: "INBOUND", messageId: "m4", textContent: "أكّد الحجز لصحبي أحمد بكره 6", createdAtUtc: new Date() },
      ],
      executionMode: "live",
      beforeWrite: async () => true,
      transport,
    });

    expect(mocks.invokeDrvoErpTool).toHaveBeenCalledTimes(1);
    const callArg = mocks.invokeDrvoErpTool.mock.calls[0]?.[0];
    expect(callArg.input.customer).toEqual({
      name: "طارق سعد",
      phone: "201001234567",
    });
    expect(callArg.input.notes).toBe("حجز لصالح: أحمد صاحبي");
    expect(res.toolAudit[0]?.outcome).toBe("EXECUTED");
  });
});
