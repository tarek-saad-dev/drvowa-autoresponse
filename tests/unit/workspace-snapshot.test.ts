import { describe, expect, it, vi } from "vitest";

import {
  knowledgeItemImportValues,
  resolveSupersedesLinks,
  snapshotKnowledgeItemFromRow,
} from "@/modules/workspace-snapshot/knowledge-item-mapping";
import {
  SNAPSHOT_FORMAT,
  SNAPSHOT_VERSION,
  snapshotCounts,
  snapshotKnowledgeItemRefKey,
  workspaceSnapshotSchema,
  type WorkspaceSnapshot,
} from "@/modules/workspace-snapshot/schema";
import {
  exportWorkspaceSnapshot,
  parseWorkspaceSnapshot,
  previewWorkspaceSnapshot,
  sanitizeIntegrationConfig,
} from "@/modules/workspace-snapshot/service";

const readMock = vi.fn();
const applyMock = vi.fn();
vi.mock("@/modules/workspace-snapshot/repository", () => ({
  readWorkspaceSnapshotData: (...args: unknown[]) => readMock(...args),
  applyWorkspaceSnapshot: (...args: unknown[]) => applyMock(...args),
}));
vi.mock("@/modules/audit/service", () => ({
  writeAuditEvent: vi.fn(async () => ({})),
}));

function fakeSnapshot(): WorkspaceSnapshot {
  return {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    exportedAtUtc: "2026-12-22T18:00:00.000Z",
    includes: { contacts: true, conversations: true },
    business: {
      name: "CUT Salon",
      slug: "cut-salon",
      category: "barber",
      countryCode: "EG",
      locale: "ar-EG",
      timezone: "Africa/Cairo",
    },
    agents: [
      {
        name: "cut bot",
        roleTitle: "موظف حجوزات",
        language: "ar",
        dialect: "مصرية",
        tone: "ودود",
        instructions: "لا تؤكد حجزًا إلا بعد تأكيد النظام.",
        isActive: true,
      },
    ],
    knowledgeBases: [{ name: "الأساسية", isActive: true }],
    knowledgeItems: [
      {
        knowledgeBaseName: "الأساسية",
        category: "SERVICE",
        title: "قص شعر",
        content: "السعر 200 جنيه",
        topicKey: null,
        topicTitle: null,
        isActive: true,
        status: "ACTIVE",
        version: 2,
        supersedes: {
          knowledgeBaseName: "الأساسية",
          category: "SERVICE",
          title: "قص شعر",
          version: 1,
        },
        validFromUtc: "2026-12-01T00:00:00.000Z",
        validToUtc: "2027-01-31T00:00:00.000Z",
        reviewAtUtc: "2027-01-15T00:00:00.000Z",
        aliases: ["حلاقة", "haircut"],
      },
      {
        knowledgeBaseName: "الأساسية",
        category: "SERVICE",
        title: "قص شعر",
        content: "السعر القديم 150 جنيه",
        topicKey: null,
        topicTitle: null,
        isActive: false,
        status: "SUPERSEDED",
        version: 1,
        supersedes: null,
        validFromUtc: null,
        validToUtc: "2026-11-30T00:00:00.000Z",
        reviewAtUtc: null,
        aliases: [],
      },
    ],
    locations: [
      {
        name: "جليم",
        code: "GLEEM",
        timezone: "Africa/Cairo",
        addressLine: null,
        city: "الإسكندرية",
        phone: null,
        isActive: true,
      },
    ],
    channelAiSetting: {
      agentName: "cut bot",
      autoReplyEnabled: true,
      debounceMs: 900,
      humanTakeoverResumePolicy: "AFTER_120_MIN",
    },
    privacy: {
      mode: "ALL",
      retentionDays: 90,
      approvedPhones: [],
      historyImportEnabled: false,
    },
    escalation: { ownerPhone: "201000000000", isEnabled: true },
    integrations: [
      {
        type: "ERP",
        status: "ACTIVE",
        externalReference: null,
        config: { baseUrl: "https://example.invalid", apiKey: "SHOULD-NOT-LEAK" },
      },
    ],
    contacts: [
      {
        externalContactKey: "201111111111@s.whatsapp.net",
        displayName: "عميل تجريبي",
        phoneNormalized: "201111111111",
      },
    ],
    conversations: [
      {
        contactExternalKey: "201111111111@s.whatsapp.net",
        status: "OPEN",
        messages: [
          {
            direction: "INBOUND",
            provider: "BAILEYS",
            providerMessageId: "msg-1",
            contentType: "TEXT",
            textContent: "عاوز أحجز",
            providerTimestampUtc: "2026-12-22T17:00:00.000Z",
            receivedAtUtc: "2026-12-22T17:00:01.000Z",
          },
        ],
      },
    ],
  };
}

describe("workspace snapshot schema", () => {
  it("round-trips export -> JSON -> import parse unchanged", () => {
    const snapshot = fakeSnapshot();
    const json = JSON.stringify(snapshot);
    const parsed = parseWorkspaceSnapshot(JSON.parse(json));
    // apiKey stripped on import; everything else identical
    expect(parsed.integrations[0].config).toEqual({
      baseUrl: "https://example.invalid",
    });
    expect({ ...parsed, integrations: snapshot.integrations }).toEqual(snapshot);
    expect(snapshotCounts(parsed)).toEqual({
      agents: 1,
      knowledgeBases: 1,
      knowledgeItems: 2,
      locations: 1,
      integrations: 1,
      contacts: 1,
      conversations: 1,
      messages: 1,
    });
  });

  it("rejects wrong format, wrong version, and broken structure", () => {
    expect(() => parseWorkspaceSnapshot({ hello: "world" })).toThrow(/format/);
    expect(() =>
      parseWorkspaceSnapshot({ ...fakeSnapshot(), version: 99 }),
    ).toThrow(/إصدار/);
    const broken = fakeSnapshot() as unknown as Record<string, unknown>;
    broken.agents = [{ name: "x" }];
    expect(() => parseWorkspaceSnapshot(broken)).toThrow(/agents/);
    expect(() => parseWorkspaceSnapshot("nope")).toThrow(/JSON/);
  });

  it("rejects unknown top-level fields (strict)", () => {
    const withSecret = {
      ...fakeSnapshot(),
      whatsappSession: { creds: "leak" },
    };
    expect(workspaceSnapshotSchema.safeParse(withSecret).success).toBe(false);
  });

  it("never carries conversation memory (M1 summaries/slots are not exported)", () => {
    const withMemory = {
      ...fakeSnapshot(),
      conversationMemory: [{ summaryText: "طلب العميل قص شعر", slots: {} }],
    };
    expect(workspaceSnapshotSchema.safeParse(withMemory).success).toBe(false);
    expect(
      workspaceSnapshotSchema.safeParse({
        ...fakeSnapshot(),
        includes: { contacts: true, conversations: true, memory: true },
      }).success,
    ).toBe(false);
  });

  it("never carries customer fact memory (M4 facts are not exported)", () => {
    const withFacts = {
      ...fakeSnapshot(),
      customerFacts: [{ factType: "PREFERRED_BRANCH", value: "حي السلام" }],
    };
    expect(workspaceSnapshotSchema.safeParse(withFacts).success).toBe(false);
  });

  it("strips secret-looking keys at any depth", () => {
    expect(
      sanitizeIntegrationConfig({
        baseUrl: "https://x",
        token: "t",
        nested: { password: "p", keep: 1, refresh_token: "r" },
        list: [{ api_key: "k", ok: true }],
      }),
    ).toEqual({
      baseUrl: "https://x",
      nested: { keep: 1 },
      list: [{ ok: true }],
    });
  });

  it("preview counts and warns about contacts + re-verification", () => {
    const preview = previewWorkspaceSnapshot(fakeSnapshot());
    expect(preview.businessName).toBe("CUT Salon");
    expect(preview.counts.knowledgeItems).toBe(2);
    expect(preview.warnings.join(" ")).toMatch(/خصوصية|جهات اتصال/);
    expect(preview.warnings.join(" ")).toMatch(/إعادة تحقق/);
  });
});

describe("workspace snapshot knowledge validity (v2)", () => {
  it("round-trips status/version/supersedes/window/review/aliases unchanged", () => {
    const snapshot = fakeSnapshot();
    const parsed = parseWorkspaceSnapshot(
      JSON.parse(JSON.stringify(snapshot)),
    );
    expect(parsed.knowledgeItems).toEqual(snapshot.knowledgeItems);
    expect(parsed.version).toBe(2);
  });

  it("imports an old v1 file with the pre-v2 defaults", () => {
    const v2 = fakeSnapshot();
    const v1 = {
      ...v2,
      version: 1,
      knowledgeItems: v2.knowledgeItems.map((item) => ({
        knowledgeBaseName: item.knowledgeBaseName,
        category: item.category,
        title: item.title,
        content: item.content,
        topicKey: item.topicKey,
        topicTitle: item.topicTitle,
        isActive: item.isActive,
      })),
    };
    const parsed = parseWorkspaceSnapshot(JSON.parse(JSON.stringify(v1)));
    expect(parsed.version).toBe(SNAPSHOT_VERSION);
    for (const item of parsed.knowledgeItems) {
      expect(item.status).toBe("ACTIVE");
      expect(item.version).toBe(1);
      expect(item.supersedes).toBeNull();
      expect(item.validFromUtc).toBeNull();
      expect(item.validToUtc).toBeNull();
      expect(item.reviewAtUtc).toBeNull();
      expect(item.aliases).toEqual([]);
    }
    // Everything else survives the upgrade untouched.
    expect(parsed.knowledgeItems.map((i) => i.title)).toEqual([
      "قص شعر",
      "قص شعر",
    ]);
    expect(parsed.agents).toEqual(v2.agents);
  });

  it("rejects validity fields smuggled into a v1 file and missing fields in v2", () => {
    const v2 = fakeSnapshot();
    expect(
      parseWorkspaceSnapshotSafe({ ...v2, version: 1 }),
    ).toBe(false);
    const missing = {
      ...v2,
      knowledgeItems: v2.knowledgeItems.map((item) => {
        const { aliases, ...rest } = item;
        void aliases;
        return rest;
      }),
    };
    expect(parseWorkspaceSnapshotSafe(missing)).toBe(false);
  });

  it("rejects invalid status, version, window, and alias overflow", () => {
    const base = fakeSnapshot();
    const withItem = (patch: Record<string, unknown>) => ({
      ...base,
      knowledgeItems: [{ ...base.knowledgeItems[0], ...patch }],
    });
    expect(parseWorkspaceSnapshotSafe(withItem({ status: "EXPIRED" }))).toBe(false);
    expect(parseWorkspaceSnapshotSafe(withItem({ version: 0 }))).toBe(false);
    expect(
      parseWorkspaceSnapshotSafe(
        withItem({
          validFromUtc: "2027-02-01T00:00:00.000Z",
          validToUtc: "2027-01-01T00:00:00.000Z",
        }),
      ),
    ).toBe(false);
    expect(
      parseWorkspaceSnapshotSafe(
        withItem({ aliases: Array.from({ length: 21 }, (_, i) => `a${i}`) }),
      ),
    ).toBe(false);
    expect(
      parseWorkspaceSnapshotSafe(
        withItem({ supersedes: { knowledgeBaseName: "x" } }),
      ),
    ).toBe(false);
  });

  it("row -> snapshot -> JSON -> import values preserves every field", () => {
    const item = snapshotKnowledgeItemFromRow({
      KnowledgeBaseName: "الأساسية",
      Category: "POLICY",
      Title: "عرض موسمي",
      Content: "خصم على الباقات",
      TopicKey: "offers",
      TopicTitle: "العروض",
      IsActive: true,
      Status: "ACTIVE",
      Version: 3,
      ValidFromUtc: new Date("2026-12-01T00:00:00.000Z"),
      ValidToUtc: new Date("2026-12-31T00:00:00.000Z"),
      ReviewAtUtc: new Date("2026-12-20T00:00:00.000Z"),
      AliasesJson: JSON.stringify(["عرض", "offer", "عرض"]),
      SupersedesBaseName: "الأساسية",
      SupersedesCategory: "POLICY",
      SupersedesTitle: "عرض موسمي",
      SupersedesVersion: 2,
    });
    const roundTripped = JSON.parse(JSON.stringify(item)) as typeof item;
    expect(roundTripped).toEqual(item);
    // Aliases normalized on the way out (dedupe), exact on the way back.
    expect(item.aliases).toEqual(["عرض", "offer"]);
    const values = knowledgeItemImportValues(roundTripped);
    expect(values.status).toBe("ACTIVE");
    expect(values.version).toBe(3);
    expect(values.validFromUtc?.toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
    expect(values.validToUtc?.toISOString()).toBe(
      "2026-12-31T00:00:00.000Z",
    );
    expect(values.reviewAtUtc?.toISOString()).toBe(
      "2026-12-20T00:00:00.000Z",
    );
    expect(JSON.parse(values.aliasesJson!)).toEqual(["عرض", "offer"]);
    expect(item.supersedes).toEqual({
      knowledgeBaseName: "الأساسية",
      category: "POLICY",
      title: "عرض موسمي",
      version: 2,
    });
  });

  it("resolves supersedes links and counts dangling/self references", () => {
    const [head, predecessor] = fakeSnapshot().knowledgeItems;
    const idByRefKey = new Map([
      [snapshotKnowledgeItemRefKey(predecessor!), "id-v1"],
      [snapshotKnowledgeItemRefKey(head!), "id-v2"],
    ]);
    const resolved = resolveSupersedesLinks({
      items: [
        { item: head!, knowledgeItemId: "id-v2" },
        { item: predecessor!, knowledgeItemId: "id-v1" },
      ],
      idByRefKey,
    });
    expect(resolved).toEqual({
      links: [{ knowledgeItemId: "id-v2", supersedesId: "id-v1" }],
      dropped: 0,
    });

    const dangling = resolveSupersedesLinks({
      items: [{ item: head!, knowledgeItemId: "id-v2" }],
      idByRefKey: new Map(),
    });
    expect(dangling).toEqual({ links: [], dropped: 1 });

    const selfRef = resolveSupersedesLinks({
      items: [
        {
          item: { ...head!, supersedes: { ...head!.supersedes!, version: 2 } },
          knowledgeItemId: "id-v2",
        },
      ],
      idByRefKey,
    });
    expect(selfRef).toEqual({ links: [], dropped: 1 });
  });
});

function parseWorkspaceSnapshotSafe(input: unknown): boolean {
  try {
    parseWorkspaceSnapshot(input);
    return true;
  } catch {
    return false;
  }
}

describe("workspace snapshot export service", () => {
  it("exports only the requested tenant and strips secrets", async () => {
    const full = fakeSnapshot();
    const data = {
      business: full.business,
      agents: full.agents,
      knowledgeBases: full.knowledgeBases,
      knowledgeItems: full.knowledgeItems,
      locations: full.locations,
      channelAiSetting: full.channelAiSetting,
      privacy: full.privacy,
      escalation: full.escalation,
      integrations: full.integrations,
      contacts: full.contacts,
      conversations: full.conversations,
    };
    readMock.mockResolvedValueOnce(data);

    const snapshot = await exportWorkspaceSnapshot({
      businessId: "11111111-1111-1111-1111-111111111111",
      actorUserId: "22222222-2222-2222-2222-222222222222",
      include: { contacts: false, conversations: false },
    });

    // tenant isolation: repository read is scoped to exactly this business
    expect(readMock).toHaveBeenCalledWith({
      businessId: "11111111-1111-1111-1111-111111111111",
      include: { contacts: false, conversations: false },
    });
    expect(JSON.stringify(snapshot)).not.toContain("SHOULD-NOT-LEAK");
    expect(snapshot.format).toBe(SNAPSHOT_FORMAT);
    expect(snapshot.version).toBe(SNAPSHOT_VERSION);
  });
});
