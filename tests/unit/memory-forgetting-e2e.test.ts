/**
 * Complete-forgetting end-to-end (in-memory SQL fake; no real SQL Server
 * is available in this environment, so statement semantics — tenant
 * scope, FK order, OBJECT_ID guards — are simulated faithfully for the
 * statements these paths issue, and that limitation is explicit):
 *
 * 1. "Forget this customer" erases facts + extraction watermark +
 *    conversation summaries + knowledge-gap events of that contact,
 *    leaving the other tenant (identical ids) and other contacts intact.
 * 2. Permanent workspace deletion erases knowledge, embeddings, gap
 *    events/drafts, facts, summaries and the business row; a snapshot
 *    export afterwards returns nothing for the deleted tenant and only
 *    the surviving tenant's knowledge (never memory derivatives).
 * 3. Workspace deletion still works before migrations 117/119/120/121/122
 *    land (memory tables absent).
 * 4. Snapshot replace-import removes derived embeddings / draft links of
 *    the replaced knowledge instead of dying on FKs or leaving stale
 *    vectors behind.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const SHARED = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const OTHER_CONTACT = "dddddddd-dddd-dddd-dddd-dddddddddddd";

type Row = Record<string, unknown>;

const engine = vi.hoisted(() => {
  const tables = new Map<string, Row[]>();
  // Every table exists unless a test marks it absent (pre-migration).
  const absent = new Set<string>();
  const existing = {
    has: (table: string) => !absent.has(table),
    add: (table: string) => absent.delete(table),
    delete: (table: string) => absent.add(table),
    clear: () => absent.clear(),
  };
  const statements: string[] = [];

  const rows = (table: string): Row[] => {
    if (!tables.has(table)) tables.set(table, []);
    return tables.get(table)!;
  };

  // FK simulation: deleting a parent row while a child still references
  // it throws, like SQL Server. [childTable, childCol, parentTable, parentCol]
  const FKS: Array<[string, string, string, string]> = [
    ["TblKnowledgeEmbedding", "KnowledgeItemID", "TblKnowledgeItem", "KnowledgeItemID"],
    ["TblKnowledgeGapDraft", "ApprovedKnowledgeItemID", "TblKnowledgeItem", "KnowledgeItemID"],
    ["TblKnowledgeItem", "SupersedesKnowledgeItemID", "TblKnowledgeItem", "KnowledgeItemID"],
    ["TblCustomerFact", "SupersededByID", "TblCustomerFact", "CustomerFactID"],
    ["TblCustomerFact", "ContactID", "TblContact", "ContactID"],
    ["TblConversationMemory", "ConversationID", "TblConversation", "ConversationID"],
    ["TblKnowledgeGapEvent", "ConversationID", "TblConversation", "ConversationID"],
    ["TblCustomerFactExtractionState", "ConversationID", "TblConversation", "ConversationID"],
  ];

  function matches(row: Row, where: string, inputs: Map<string, unknown>): boolean {
    const w = where.replace(/\s+/g, " ").trim();
    if (!w) return true;
    // Subquery conditions used by forget/replace paths.
    const convSub = w.match(
      /ConversationID IN \( SELECT ConversationID FROM dbo\.TblConversation WHERE BusinessID = @businessId AND ContactID = @contactId \)/,
    );
    if (convSub) {
      const convIds = new Set(
        rows("TblConversation")
          .filter(
            (c) =>
              c.BusinessID === inputs.get("businessId")
              && c.ContactID === inputs.get("contactId"),
          )
          .map((c) => c.ConversationID),
      );
      const rest = w.replace(convSub[0], "1 = 1");
      return convIds.has(row.ConversationID) && matches(row, rest, inputs);
    }
    const itemSub = w.match(
      /ApprovedKnowledgeItemID IN \( SELECT KnowledgeItemID FROM TblKnowledgeItem WHERE BusinessID = @businessId \)/,
    );
    if (itemSub) {
      const itemIds = new Set(
        rows("TblKnowledgeItem")
          .filter((i) => i.BusinessID === inputs.get("businessId"))
          .map((i) => i.KnowledgeItemID),
      );
      const rest = w.replace(itemSub[0], "1 = 1");
      return itemIds.has(row.ApprovedKnowledgeItemID) && matches(row, rest, inputs);
    }
    return w.split(/ AND /i).every((part) => {
      const p = part.trim().replace(/^\(|\)$/g, "");
      if (p === "1 = 1") return true;
      const eq = p.match(/^(\w+) = @(\w+)$/);
      if (eq) return row[eq[1]!] === inputs.get(eq[2]!);
      const notNull = p.match(/^(\w+) IS NOT NULL$/);
      if (notNull) return row[notNull[1]!] != null;
      const lit = p.match(/^(\w+) = N?'([^']*)'$/);
      if (lit) return row[lit[1]!] === lit[2];
      // Unknown condition on an empty/irrelevant table: no rows match.
      return false;
    });
  }

  function deleteFrom(
    table: string,
    where: string,
    inputs: Map<string, unknown>,
    limit?: number,
  ): number {
    if (!existing.has(table)) {
      throw new Error(`Invalid object name '${table}'`);
    }
    const all = rows(table);
    const victims = all.filter((r) => matches(r, where, inputs));
    const toDelete = limit ? victims.slice(0, limit) : victims;
    for (const [child, childCol, parent, parentCol] of FKS) {
      if (parent !== table) continue;
      // Identical ids across tenants: only same-tenant children block.
      const deletedKeys = new Set(
        toDelete.map((r) => `${String(r.BusinessID)}|${String(r[parentCol])}`),
      );
      const blockers = rows(child).filter(
        (r) =>
          r[childCol] != null
          && deletedKeys.has(`${String(r.BusinessID)}|${String(r[childCol])}`)
          && !toDelete.includes(r as never),
      );
      if (blockers.length > 0) {
        throw new Error(
          `FK conflict: ${child}.${childCol} references ${table}`,
        );
      }
    }
    tables.set(
      table,
      all.filter((r) => !toDelete.includes(r)),
    );
    return toDelete.length;
  }

  function runSegment(
    segment: string,
    inputs: Map<string, unknown>,
  ): { recordset: Row[]; rowsAffected: number[] } {
    const text = segment
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^BEGIN\b/i, "")
      .replace(/\bEND$/i, "")
      .trim()
      .replace(/;$/, "")
      .trim();
    if (!text) return { recordset: [], rowsAffected: [] };

    const guard = text.match(
      /^IF OBJECT_ID\(N'dbo\.(\w+)', N'U'\) IS NOT NULL (.+)$/i,
    );
    if (guard) {
      if (!existing.has(guard[1]!)) return { recordset: [], rowsAffected: [] };
      return runSegment(guard[2]!, inputs);
    }
    const countGuard = text.match(
      /^IF OBJECT_ID\(N'dbo\.(\w+)', N'U'\) IS NULL SELECT 0 AS Total;? ELSE SELECT COUNT\(1\) AS Total FROM dbo\.(\w+) WHERE (.+)$/i,
    );
    if (countGuard) {
      if (!existing.has(countGuard[1]!)) {
        return { recordset: [{ Total: 0 }], rowsAffected: [1] };
      }
      const total = rows(countGuard[2]!).filter((r) =>
        matches(r, countGuard[3]!, inputs),
      ).length;
      return { recordset: [{ Total: total }], rowsAffected: [1] };
    }

    let m = text.match(
      /^DELETE TOP \((\d+)\) FROM (\w+) WHERE (.+)$/i,
    );
    if (m) {
      const n = deleteFrom(m[2]!, m[3]!, inputs, Number(m[1]));
      return { recordset: [], rowsAffected: [n] };
    }
    m = text.match(/^DELETE FROM (?:dbo\.)?(\w+) WHERE (.+)$/i);
    if (m) {
      const n = deleteFrom(m[1]!, m[2]!, inputs);
      return { recordset: [], rowsAffected: [n] };
    }
    m = text.match(/^UPDATE (?:dbo\.)?(\w+) SET (.+?) WHERE (.+)$/i);
    if (m) {
      const table = m[1]!;
      if (!existing.has(table)) throw new Error(`Invalid object name '${table}'`);
      let n = 0;
      for (const row of rows(table)) {
        if (!matches(row, m[3]!, inputs)) continue;
        for (const assign of m[2]!.split(",")) {
          const a = assign.trim().match(/^(\w+) ?= ?(.+)$/);
          if (!a) continue;
          const value = a[2]!.trim();
          row[a[1]!] = value === "NULL"
            ? null
            : value.startsWith("@")
              ? inputs.get(value.slice(1))
              : value.replace(/^N?'|'$/g, "");
        }
        n += 1;
      }
      return { recordset: [], rowsAffected: [n] };
    }
    m = text.match(/^INSERT INTO (?:dbo\.)?(\w+) \(([^)]+)\) VALUES \((.+)\)$/i);
    if (m) {
      const cols = m[2]!.split(",").map((c) => c.trim());
      const vals = m[3]!.split(",").map((v) => v.trim());
      const row: Row = {};
      cols.forEach((col, i) => {
        const v = vals[i]!;
        row[col] = v === "NULL"
          ? null
          : v.startsWith("@")
            ? inputs.get(v.slice(1))
            : v.replace(/^N?'|'$/g, "");
      });
      rows(m[1]!).push(row);
      existing.add(m[1]!);
      return { recordset: [], rowsAffected: [1] };
    }
    if (/^MERGE /i.test(text)) return { recordset: [], rowsAffected: [0] };

    if (/^SELECT /i.test(text)) {
      return { recordset: selectRows(text, inputs), rowsAffected: [0] };
    }
    return { recordset: [], rowsAffected: [0] };
  }

  function selectRows(text: string, inputs: Map<string, unknown>): Row[] {
    const businessId = inputs.get("businessId");
    const byBusiness = (table: string) =>
      rows(table).filter((r) => r.BusinessID === businessId);
    if (/FROM TblBusiness WHERE/i.test(text) || /FROM TblBusiness WITH/i.test(text)) {
      return rows("TblBusiness").filter((r) => r.BusinessID === businessId);
    }
    if (/ExternalAccountKey FROM TblChannelConnection/i.test(text)) {
      return byBusiness("TblChannelConnection").map((r) => ({
        ExternalAccountKey: r.ExternalAccountKey ?? null,
      }));
    }
    if (/TblBusinessMember m/i.test(text)) return [];
    if (/FROM TblKnowledgeItem i/i.test(text)) {
      // Snapshot export join (tenant-scoped in SQL; engine mirrors it).
      return byBusiness("TblKnowledgeItem").map((i) => ({
        KnowledgeBaseName:
          rows("TblKnowledgeBase").find(
            (b) =>
              b.KnowledgeBaseID === i.KnowledgeBaseID
              && b.BusinessID === i.BusinessID,
          )?.Name ?? "الأساسية",
        Category: i.Category,
        Title: i.Title,
        Content: i.Content,
        TopicKey: i.TopicKey ?? null,
        TopicTitle: i.TopicTitle ?? null,
        IsActive: i.IsActive,
        Status: i.Status ?? "ACTIVE",
        Version: i.Version ?? 1,
        ValidFromUtc: null,
        ValidToUtc: null,
        ReviewAtUtc: null,
        AliasesJson: i.AliasesJson ?? null,
        SupersedesBaseName: null,
        SupersedesCategory: null,
        SupersedesTitle: null,
        SupersedesVersion: null,
      }));
    }
    if (/FROM TblConversation c/i.test(text)) {
      return byBusiness("TblConversation").map((c) => ({
        ConversationID: c.ConversationID,
        ExternalContactKey:
          rows("TblContact").find(
            (ct) =>
              ct.ContactID === c.ContactID && ct.BusinessID === c.BusinessID,
          )?.ExternalContactKey ?? "",
        Status: c.Status ?? "OPEN",
      }));
    }
    const from = text.match(/FROM (?:dbo\.)?(\w+)/i);
    if (from && existing.has(from[1]!)) {
      return /BusinessID = @businessId/i.test(text)
        ? byBusiness(from[1]!)
        : [...rows(from[1]!)];
    }
    return [];
  }

  async function query(
    text: string,
    inputs: Array<{ name: string; value: unknown }> = [],
  ) {
    statements.push(text);
    const map = new Map(inputs.map((i) => [i.name, i.value]));
    // Split batches on semicolons that end a statement (our SQL has no
    // semicolons inside string literals on these paths).
    const segments = text.split(/;\s*(?=(?:IF|DELETE|UPDATE|INSERT|MERGE|SELECT)\b)/i);
    let last: { recordset: Row[]; rowsAffected: number[] } = {
      recordset: [],
      rowsAffected: [],
    };
    const rowsAffected: number[] = [];
    for (const segment of segments) {
      last = runSegment(segment.trim()
      .replace(/;$/, ""), map);
      rowsAffected.push(...last.rowsAffected);
    }
    return { recordset: last.recordset, rowsAffected };
  }

  return { tables, existing, statements, rows, query };
});

vi.mock("@/lib/db", () => {
  const sqlType = () => ({});
  return {
    sql: {
      UniqueIdentifier: sqlType,
      NVarChar: sqlType,
      VarChar: sqlType,
      Char: sqlType,
      Int: sqlType,
      Bit: sqlType,
      DateTime2: sqlType,
      DateTime: sqlType,
      Date: sqlType,
      Decimal: sqlType,
      MAX: -1,
    },
    query: engine.query,
    execute: async (
      text: string,
      inputs: Array<{ name: string; value: unknown }> = [],
    ) => {
      const r = await engine.query(text, inputs);
      return r.rowsAffected.reduce((s, n) => s + n, 0);
    },
    withTransaction: async (
      fn: (trx: unknown) => Promise<unknown>,
    ) => {
      const trx = {
        query: engine.query,
        execute: async (
          text: string,
          inputs: Array<{ name: string; value: unknown }> = [],
        ) => {
          const r = await engine.query(text, inputs);
          return r.rowsAffected.reduce((s, n) => s + n, 0);
        },
      };
      return fn(trx);
    },
  };
});
vi.mock("@/modules/audit/service", () => ({
  writeAuditEvent: vi.fn(async () => ({})),
}));
vi.mock("@/modules/channels/runtime-client", () => ({
  purgeAccount: vi.fn(async () => ({
    existed: false,
    complete: true,
    failures: [],
  })),
}));

import {
  forgetCustomerMemory,
  listActiveCustomerFacts,
} from "@/modules/ai/customer-fact-repository";
import { getConversationMemory } from "@/modules/ai/conversation-memory-repository";
import { listKnowledgeEmbeddings } from "@/modules/ai/knowledge-embedding-repository";
import {
  getKnowledgeGapDraft,
  listKnowledgeGapEvents,
} from "@/modules/ai/knowledge-gap-repository";
import { deleteWorkspacePermanently } from "@/modules/platform-admin/delete-workspace";
import {
  applyWorkspaceSnapshot,
  readWorkspaceSnapshotData,
} from "@/modules/workspace-snapshot/repository";
import {
  SNAPSHOT_FORMAT,
  SNAPSHOT_VERSION,
  type WorkspaceSnapshot,
} from "@/modules/workspace-snapshot/schema";

const MEMORY_TABLES = [
  "TblConversationMemory",
  "TblKnowledgeEmbedding",
  "TblCustomerFact",
  "TblCustomerFactExtractionState",
  "TblKnowledgeGapEvent",
  "TblKnowledgeGapDraft",
  "TblWhatsAppDisconnectAlertNotification",
];

function seedTenant(businessId: string, slug: string, marker: string) {
  const add = (table: string, row: Row) => {
    engine.existing.add(table);
    engine.rows(table).push(row);
  };
  add("TblBusiness", {
    BusinessID: businessId, Name: marker, Slug: slug, Status: "ACTIVE",
    Category: "salon", CountryCode: "EG", Locale: "ar-EG",
    Timezone: "Africa/Cairo",
  });
  add("TblContact", {
    BusinessID: businessId, ContactID: SHARED,
    ExternalContactKey: `key-${slug}`, DisplayName: marker,
    PhoneNormalized: "201000000000",
  });
  add("TblConversation", {
    BusinessID: businessId, ConversationID: SHARED, ContactID: SHARED,
    Status: "OPEN",
  });
  add("TblKnowledgeBase", {
    BusinessID: businessId, KnowledgeBaseID: SHARED, Name: "الأساسية",
    IsActive: true,
  });
  add("TblKnowledgeItem", {
    BusinessID: businessId, KnowledgeItemID: SHARED,
    KnowledgeBaseID: SHARED, Category: "SERVICE",
    Title: `قص شعر ${marker}`, Content: `معرفة ${marker}`,
    IsActive: true, Status: "ACTIVE", Version: 1,
    SupersedesKnowledgeItemID: null, AliasesJson: null,
  });
  add("TblKnowledgeEmbedding", {
    BusinessID: businessId, KnowledgeItemID: SHARED,
    EmbeddingJson: "[0.1,0.2]", ContentHash: marker,
  });
  add("TblCustomerFact", {
    BusinessID: businessId, CustomerFactID: SHARED, ContactID: SHARED,
    FactType: "PREFERRED_BRANCH", FactValue: `حقيقة ${marker}`,
    SupersededByID: null,
  });
  add("TblCustomerFactExtractionState", {
    BusinessID: businessId, ContactID: SHARED, ConversationID: SHARED,
    ExtractedMessageCount: 12,
  });
  add("TblConversationMemory", {
    BusinessID: businessId, ConversationID: SHARED,
    SummaryText: `ملخص ${marker}`, SummarizedMessageCount: 30,
    SlotsJson: "{}",
  });
  add("TblKnowledgeGapEvent", {
    BusinessID: businessId, GapEventID: SHARED, ConversationID: SHARED,
    NormalizedQuestion: `سؤال فجوة ${marker}`,
  });
  add("TblKnowledgeGapDraft", {
    BusinessID: businessId, DraftID: SHARED, ClusterKey: marker,
    Title: `مسودة ${marker}`, ApprovedKnowledgeItemID: SHARED,
    Status: "APPROVED",
  });
  add("TblAgent", {
    BusinessID: businessId, AgentID: SHARED, Name: `وكيل ${marker}`,
    RoleTitle: "حجوزات", Language: "ar", Dialect: null, Tone: null,
    Instructions: null, IsActive: true,
  });
  add("TblLocation", {
    BusinessID: businessId, LocationID: SHARED, Name: `فرع ${marker}`,
    Code: null, Timezone: null, AddressLine: null, City: null,
    Phone: null, IsActive: true,
  });
  add("TblChannelConnection", {
    BusinessID: businessId, ChannelConnectionID: SHARED,
    ExternalAccountKey: null, Channel: "WHATSAPP", Provider: "BAILEYS",
    WhatsAppHistoryImportEnabled: false,
  });
  add("TblMessage", {
    BusinessID: businessId, MessageID: SHARED, ConversationID: SHARED,
    ContactID: SHARED, Direction: "INBOUND", Provider: "BAILEYS",
    ProviderMessageID: `m-${slug}`, ContentType: "TEXT",
    TextContent: `رسالة ${marker}`, ProviderTimestampUtc: null,
    ReceivedAtUtc: new Date("2026-12-23T00:00:00Z"),
  });
}

function tenantRows(table: string, businessId: string): Row[] {
  return engine.rows(table).filter((r) => r.BusinessID === businessId);
}

beforeEach(() => {
  engine.tables.clear();
  engine.existing.clear();
  engine.statements.length = 0;
  seedTenant(A, "tenant-a", "النشاط الأول");
  seedTenant(B, "tenant-b", "النشاط الثاني");
});

describe("forget this customer (complete erasure, identical ids)", () => {
  it("erases facts, watermark, summaries and gap events of that contact only", async () => {
    // Another contact of tenant A whose memory must survive.
    engine.rows("TblContact").push({
      BusinessID: A, ContactID: OTHER_CONTACT, ExternalContactKey: "k2",
    });
    engine.rows("TblConversation").push({
      BusinessID: A, ConversationID: OTHER_CONTACT, ContactID: OTHER_CONTACT,
    });
    engine.rows("TblCustomerFact").push({
      BusinessID: A, CustomerFactID: OTHER_CONTACT, ContactID: OTHER_CONTACT,
      FactValue: "حقيقة عميل آخر", SupersededByID: null,
    });
    engine.rows("TblConversationMemory").push({
      BusinessID: A, ConversationID: OTHER_CONTACT, SummaryText: "ملخص آخر",
    });

    const result = await forgetCustomerMemory({
      businessId: A,
      contactId: SHARED,
    });
    expect(result).toEqual({
      factsDeleted: 1,
      extractionStatesDeleted: 1,
      conversationMemoriesDeleted: 1,
      gapEventsDeleted: 1,
    });
    for (const table of [
      "TblCustomerFact",
      "TblCustomerFactExtractionState",
      "TblConversationMemory",
      "TblKnowledgeGapEvent",
    ]) {
      const remaining = tenantRows(table, A);
      expect(
        remaining.every(
          (r) => r.ContactID === OTHER_CONTACT || r.ConversationID === OTHER_CONTACT,
        ),
        table,
      ).toBe(true);
      // The other tenant's identical-id rows are untouched.
      expect(tenantRows(table, B), table).toHaveLength(1);
    }
    expect(
      JSON.stringify(tenantRows("TblCustomerFact", A)),
    ).not.toContain("النشاط الأول");
  });
});

describe("delete workspace (complete forgetting + snapshot after)", () => {
  it("erases every memory derivative and the snapshot returns nothing of it", async () => {
    const result = await deleteWorkspacePermanently({
      businessId: A,
      confirmSlug: "tenant-a",
      actorUserId: "admin-1",
    });
    expect(result.deletedRows.TblBusiness).toBe(1);
    for (const table of [
      ...MEMORY_TABLES.filter((t) => t !== "TblWhatsAppDisconnectAlertNotification"),
      "TblKnowledgeItem",
      "TblKnowledgeBase",
      "TblContact",
      "TblConversation",
      "TblMessage",
      "TblAgent",
      "TblLocation",
      "TblBusiness",
    ]) {
      expect(tenantRows(table, A), table).toHaveLength(0);
      if (table !== "TblBusiness") {
        expect(tenantRows(table, B), `${table} tenant B`).toHaveLength(1);
      }
    }

    // Snapshot after deletion: nothing to export for A…
    await expect(
      readWorkspaceSnapshotData({
        businessId: A,
        include: { contacts: true, conversations: true },
      }),
    ).rejects.toThrow(/not found/i);

    // …and B's snapshot carries only B knowledge, never memory derivatives.
    const snapshotB = await readWorkspaceSnapshotData({
      businessId: B,
      include: { contacts: true, conversations: true },
    });
    const json = JSON.stringify(snapshotB);
    expect(json).toContain("معرفة النشاط الثاني");
    expect(json).not.toContain("النشاط الأول");
    expect(json).not.toContain("حقيقة");
    expect(json).not.toContain("ملخص");
    expect(json).not.toContain("سؤال فجوة");
    expect(json).not.toContain("Embedding");
  });

  it("still deletes the workspace before memory migrations land", async () => {
    for (const table of MEMORY_TABLES) {
      engine.existing.delete(table);
      engine.tables.set(
        table,
        engine.rows(table).filter((r) => r.BusinessID !== A),
      );
    }
    const result = await deleteWorkspacePermanently({
      businessId: A,
      confirmSlug: "tenant-a",
      actorUserId: "admin-1",
    });
    expect(result.deletedRows.TblBusiness).toBe(1);
    expect(tenantRows("TblBusiness", A)).toHaveLength(0);
    expect(tenantRows("TblKnowledgeItem", B)).toHaveLength(1);
  });
});

describe("snapshot replace-import forgetting", () => {
  it("removes derived embeddings and draft links of replaced knowledge", async () => {
    const snapshot: WorkspaceSnapshot = {
      format: SNAPSHOT_FORMAT,
      version: SNAPSHOT_VERSION,
      exportedAtUtc: "2026-12-23T00:00:00.000Z",
      includes: { contacts: false, conversations: false },
      business: {
        name: "النشاط الأول", slug: "tenant-a", category: "salon",
        countryCode: "EG", locale: "ar-EG", timezone: "Africa/Cairo",
      },
      agents: [],
      knowledgeBases: [{ name: "الأساسية", isActive: true }],
      knowledgeItems: [
        {
          knowledgeBaseName: "الأساسية", category: "SERVICE",
          title: "خدمة جديدة", content: "محتوى مستورد جديد",
          topicKey: null, topicTitle: null, isActive: true,
          status: "ACTIVE", version: 1, supersedes: null,
          validFromUtc: null, validToUtc: null, reviewAtUtc: null,
          aliases: [],
        },
      ],
      locations: [],
      channelAiSetting: null,
      privacy: {
        mode: null, retentionDays: null, approvedPhones: [],
        historyImportEnabled: null,
      },
      escalation: null,
      integrations: [],
    } as WorkspaceSnapshot;

    await applyWorkspaceSnapshot({
      businessId: A,
      actorUserId: "admin-1",
      snapshot,
      mode: "replace",
    });

    // Old knowledge + its derived vector are gone; draft link nulled.
    expect(tenantRows("TblKnowledgeEmbedding", A)).toHaveLength(0);
    const itemsA = tenantRows("TblKnowledgeItem", A);
    expect(itemsA).toHaveLength(1);
    expect(itemsA[0]?.Title).toBe("خدمة جديدة");
    expect(tenantRows("TblKnowledgeGapDraft", A)[0]?.ApprovedKnowledgeItemID)
      .toBeNull();
    // Other tenant untouched.
    expect(tenantRows("TblKnowledgeEmbedding", B)).toHaveLength(1);
    expect(tenantRows("TblKnowledgeItem", B)[0]?.Title).toContain("الثاني");
    expect(tenantRows("TblKnowledgeGapDraft", B)[0]?.ApprovedKnowledgeItemID)
      .toBe(SHARED);
  });
});

describe("repository row-scope defense (mixed-tenant result sets)", () => {
  const mixedDeps = (rows: Row[]) =>
    ({
      query: async () => ({ recordset: rows, rowsAffected: [rows.length] }),
    }) as never;

  it("embedding list drops the other tenant's vector with the same item id", async () => {
    const rows = await listKnowledgeEmbeddings(
      A,
      mixedDeps([
        {
          BusinessID: A, KnowledgeItemID: SHARED, EmbeddingModel: "fake",
          Dimensions: 2, ContentHash: "a", EmbeddingJson: "[1,0]",
        },
        {
          BusinessID: B, KnowledgeItemID: SHARED, EmbeddingModel: "fake",
          Dimensions: 2, ContentHash: "b", EmbeddingJson: "[0,1]",
        },
      ]),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.contentHash).toBe("a");
  });

  it("fact list drops foreign tenant/contact rows with identical ids", async () => {
    const base = {
      CustomerFactID: SHARED, FactType: "PREFERRED_BRANCH",
      Source: "CONVERSATION", SourceConversationID: null, Confidence: 0.9,
      ValidFromUtc: new Date(), ValidToUtc: null, SupersededByID: null,
      CreatedAtUtc: new Date(),
    };
    const facts = await listActiveCustomerFacts(
      { businessId: A, contactId: SHARED },
      mixedDeps([
        { ...base, BusinessID: A, ContactID: SHARED, FactValue: "أول" },
        { ...base, BusinessID: B, ContactID: SHARED, FactValue: "ثانٍ" },
        { ...base, BusinessID: A, ContactID: OTHER_CONTACT, FactValue: "آخر" },
      ]),
    );
    expect(facts.map((f) => f.value)).toEqual(["أول"]);
  });

  it("gap event list and draft get drop foreign rows", async () => {
    const event = {
      GapEventID: SHARED, ConversationID: SHARED, EventType: "ABSTENTION",
      NormalizedQuestion: "سؤال", QuestionHash: "h".repeat(64),
      BestKeywordScore: 0, BestVectorSimilarity: null, SelectedCount: 0,
      SelectionMode: null, Reason: null, CreatedAtUtc: new Date(),
    };
    const events = await listKnowledgeGapEvents(
      { businessId: A, sinceUtc: new Date(0) },
      mixedDeps([
        { ...event, BusinessID: A },
        { ...event, BusinessID: B, NormalizedQuestion: "سرّي" },
      ]),
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.businessId).toBe(A);

    const draftRow = {
      DraftID: SHARED, BusinessID: B, ClusterKey: "k".repeat(64),
      Title: "مسودة ثانية", Content: "سرّي", Category: "FAQ",
      AliasesJson: null, Cause: "MISSING", Volume: 1, PriorityScore: 1,
      Status: "PENDING", ApprovedKnowledgeItemID: null,
      ReviewedByUserId: null, ReviewedAtUtc: null,
      CreatedAtUtc: new Date(), UpdatedAtUtc: new Date(),
    };
    await expect(
      getKnowledgeGapDraft(
        { businessId: A, draftId: SHARED },
        mixedDeps([draftRow]),
      ),
    ).resolves.toBeNull();
  });

  it("conversation memory get drops a foreign summary with the same conversation id", async () => {
    const trx = {
      query: async () => ({
        recordset: [
          {
            BusinessID: B, ConversationID: SHARED,
            SummaryText: "ملخص النشاط الثاني", SummarizedMessageCount: 9,
            SlotsJson: "{}", CreatedAtUtc: new Date(), UpdatedAtUtc: new Date(),
          },
        ],
        rowsAffected: [1],
      }),
      execute: async () => 0,
    };
    await expect(
      getConversationMemory(
        { businessId: A, conversationId: SHARED },
        trx as never,
      ),
    ).resolves.toBeNull();
  });
});
