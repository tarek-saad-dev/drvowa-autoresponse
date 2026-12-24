import { randomUUID } from "node:crypto";

import { query, sql, withTransaction, type TransactionClient } from "@/lib/db";
import { writeAuditEvent } from "@/modules/audit/service";

import {
  knowledgeItemImportValues,
  resolveSupersedesLinks,
  snapshotKnowledgeItemFromRow,
  type KnowledgeItemSnapshotRow,
} from "./knowledge-item-mapping";
import {
  snapshotCounts,
  snapshotKnowledgeItemRefKey,
  type WorkspaceSnapshot,
} from "./schema";

export type SnapshotInclude = { contacts: boolean; conversations: boolean };
export type SnapshotImportMode = "replace" | "merge";

type Db = Pick<TransactionClient, "query">;
const poolDb: Db = { query };

const bid = (businessId: string) => ({
  name: "businessId",
  type: sql.UniqueIdentifier,
  value: businessId,
});

function parseConfigJson(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Reads everything the snapshot needs for one business. Tenant-scoped. */
export async function readWorkspaceSnapshotData(params: {
  businessId: string;
  include: SnapshotInclude;
}): Promise<Omit<WorkspaceSnapshot, "format" | "version" | "exportedAtUtc" | "includes">> {
  const { businessId, include } = params;
  const db = poolDb;

  const businessRows = await db.query<{
    Name: string; Slug: string; Category: string; CountryCode: string;
    Locale: string; Timezone: string;
  }>(
    `SELECT Name, Slug, Category, CountryCode, Locale, Timezone
     FROM TblBusiness WHERE BusinessID = @businessId`,
    [bid(businessId)],
  );
  const business = businessRows.recordset[0];
  if (!business) throw new Error("Business not found");

  const agents = await db.query<{
    Name: string; RoleTitle: string; Language: string; Dialect: string | null;
    Tone: string | null; Instructions: string | null; IsActive: boolean;
  }>(
    `SELECT Name, RoleTitle, Language, Dialect, Tone, Instructions, IsActive
     FROM TblAgent WHERE BusinessID = @businessId ORDER BY Name`,
    [bid(businessId)],
  );

  const bases = await db.query<{ Name: string; IsActive: boolean }>(
    `SELECT Name, IsActive FROM TblKnowledgeBase
     WHERE BusinessID = @businessId ORDER BY CreatedAtUtc ASC`,
    [bid(businessId)],
  );

  // Validity/versioning columns (migration 118, same requirement as the
  // knowledge repository) plus the superseded predecessor's portable
  // identity, so the export can carry a resolvable supersedes reference
  // instead of a raw ID that will not exist after a restore.
  const items = await db.query<KnowledgeItemSnapshotRow>(
    `SELECT b.Name AS KnowledgeBaseName, i.Category, i.Title, i.Content,
            i.TopicKey, i.TopicTitle, i.IsActive,
            i.Status, i.Version, i.ValidFromUtc, i.ValidToUtc,
            i.ReviewAtUtc, i.AliasesJson,
            sb.Name AS SupersedesBaseName, s.Category AS SupersedesCategory,
            s.Title AS SupersedesTitle, s.Version AS SupersedesVersion
     FROM TblKnowledgeItem i
     INNER JOIN TblKnowledgeBase b
       ON b.KnowledgeBaseID = i.KnowledgeBaseID AND b.BusinessID = i.BusinessID
     LEFT JOIN TblKnowledgeItem s
       ON s.KnowledgeItemID = i.SupersedesKnowledgeItemID
      AND s.BusinessID = i.BusinessID
     LEFT JOIN TblKnowledgeBase sb
       ON sb.KnowledgeBaseID = s.KnowledgeBaseID AND sb.BusinessID = s.BusinessID
     WHERE i.BusinessID = @businessId
     ORDER BY i.Category, i.Title, i.Version`,
    [bid(businessId)],
  );

  const locations = await db.query<{
    Name: string; Code: string | null; Timezone: string | null;
    AddressLine: string | null; City: string | null; Phone: string | null;
    IsActive: boolean;
  }>(
    `SELECT Name, Code, Timezone, AddressLine, City, Phone, IsActive
     FROM TblLocation WHERE BusinessID = @businessId ORDER BY Name`,
    [bid(businessId)],
  );

  const channelSetting = await db.query<{
    AgentName: string | null; AutoReplyEnabled: boolean; DebounceMs: number;
    HumanTakeoverResumePolicy: string;
  }>(
    `SELECT TOP 1 a.Name AS AgentName, s.AutoReplyEnabled, s.DebounceMs,
            s.HumanTakeoverResumePolicy
     FROM TblChannelAiSetting s
     LEFT JOIN TblAgent a ON a.AgentID = s.AgentID AND a.BusinessID = s.BusinessID
     WHERE s.BusinessID = @businessId
     ORDER BY s.CreatedAtUtc ASC`,
    [bid(businessId)],
  );

  const privacyMode = await db.query<{ Mode: string }>(
    `SELECT Mode FROM TblWhatsAppPrivacyMode WHERE BusinessID = @businessId`,
    [bid(businessId)],
  );
  const retention = await db.query<{ RetentionDays: number | null }>(
    `SELECT RetentionDays FROM TblWhatsAppRetentionPreference
     WHERE BusinessID = @businessId`,
    [bid(businessId)],
  );
  const approved = await db.query<{ PhoneNormalized: string }>(
    `SELECT PhoneNormalized FROM TblWhatsAppApprovedContact
     WHERE BusinessID = @businessId ORDER BY PhoneNormalized`,
    [bid(businessId)],
  );
  const history = await db.query<{ WhatsAppHistoryImportEnabled: boolean | null }>(
    `SELECT TOP 1 WhatsAppHistoryImportEnabled FROM TblChannelConnection
     WHERE BusinessID = @businessId AND Channel = N'WHATSAPP' AND Provider = N'BAILEYS'
     ORDER BY CreatedAtUtc ASC`,
    [bid(businessId)],
  );

  const escalation = await db.query<{
    OwnerPhone: string | null; IsEnabled: boolean;
  }>(
    `SELECT OwnerPhone, IsEnabled FROM TblHumanEscalationSetting
     WHERE BusinessID = @businessId`,
    [bid(businessId)],
  );

  const integrations = await db.query<{
    Type: string; Status: string; ExternalReference: string | null;
    ConfigJson: string | null;
  }>(
    `SELECT Type, Status, ExternalReference, ConfigJson FROM TblIntegration
     WHERE BusinessID = @businessId ORDER BY Type`,
    [bid(businessId)],
  );

  let contacts: WorkspaceSnapshot["contacts"];
  let conversations: WorkspaceSnapshot["conversations"];

  if (include.contacts || include.conversations) {
    const contactRows = await db.query<{
      ExternalContactKey: string; DisplayName: string | null;
      PhoneNormalized: string | null;
    }>(
      `SELECT ExternalContactKey, DisplayName, PhoneNormalized
       FROM TblContact WHERE BusinessID = @businessId
       ORDER BY ExternalContactKey`,
      [bid(businessId)],
    );
    contacts = contactRows.recordset.map((r) => ({
      externalContactKey: r.ExternalContactKey,
      displayName: r.DisplayName,
      phoneNormalized: r.PhoneNormalized,
    }));
  }

  if (include.conversations) {
    const convRows = await db.query<{
      ConversationID: string; ExternalContactKey: string; Status: string;
    }>(
      `SELECT c.ConversationID, ct.ExternalContactKey, c.Status
       FROM TblConversation c
       INNER JOIN TblContact ct
         ON ct.ContactID = c.ContactID AND ct.BusinessID = c.BusinessID
       WHERE c.BusinessID = @businessId
       ORDER BY ct.ExternalContactKey`,
      [bid(businessId)],
    );
    const messageRows = await db.query<{
      ConversationID: string; Direction: string; Provider: string;
      ProviderMessageID: string; ContentType: string;
      TextContent: string | null; ProviderTimestampUtc: Date | null;
      ReceivedAtUtc: Date;
    }>(
      `SELECT ConversationID, Direction, Provider, ProviderMessageID,
              ContentType, TextContent, ProviderTimestampUtc, ReceivedAtUtc
       FROM TblMessage WHERE BusinessID = @businessId
       ORDER BY ReceivedAtUtc ASC`,
      [bid(businessId)],
    );
    const byConversation = new Map<string, NonNullable<WorkspaceSnapshot["conversations"]>[number]["messages"]>();
    for (const m of messageRows.recordset) {
      const list = byConversation.get(m.ConversationID) ?? [];
      list.push({
        direction: m.Direction as "INBOUND" | "OUTBOUND",
        provider: m.Provider,
        providerMessageId: m.ProviderMessageID,
        contentType: m.ContentType as "TEXT" | "UNKNOWN",
        textContent: m.TextContent,
        providerTimestampUtc: m.ProviderTimestampUtc
          ? new Date(m.ProviderTimestampUtc).toISOString()
          : null,
        receivedAtUtc: new Date(m.ReceivedAtUtc).toISOString(),
      });
      byConversation.set(m.ConversationID, list);
    }
    conversations = convRows.recordset.map((c) => ({
      contactExternalKey: c.ExternalContactKey,
      status: c.Status as "OPEN" | "CLOSED",
      messages: byConversation.get(c.ConversationID) ?? [],
    }));
  }

  const setting = channelSetting.recordset[0];
  const esc = escalation.recordset[0];

  return {
    business: {
      name: business.Name,
      slug: business.Slug,
      category: business.Category,
      countryCode: business.CountryCode,
      locale: business.Locale,
      timezone: business.Timezone,
    },
    agents: agents.recordset.map((a) => ({
      name: a.Name,
      roleTitle: a.RoleTitle,
      language: a.Language,
      dialect: a.Dialect,
      tone: a.Tone,
      instructions: a.Instructions,
      isActive: Boolean(a.IsActive),
    })),
    knowledgeBases: bases.recordset.map((b) => ({
      name: b.Name,
      isActive: Boolean(b.IsActive),
    })),
    knowledgeItems: items.recordset.map(snapshotKnowledgeItemFromRow),
    locations: locations.recordset.map((l) => ({
      name: l.Name,
      code: l.Code,
      timezone: l.Timezone,
      addressLine: l.AddressLine,
      city: l.City,
      phone: l.Phone,
      isActive: Boolean(l.IsActive),
    })),
    channelAiSetting: setting
      ? {
          agentName: setting.AgentName,
          autoReplyEnabled: Boolean(setting.AutoReplyEnabled),
          debounceMs: setting.DebounceMs,
          humanTakeoverResumePolicy: setting.HumanTakeoverResumePolicy,
        }
      : null,
    privacy: {
      mode: (privacyMode.recordset[0]?.Mode as
        | "ALL" | "BUSINESS_ONLY" | "MANUAL" | undefined) ?? null,
      retentionDays: (retention.recordset[0]?.RetentionDays as
        | 7 | 30 | 90 | 180 | 365 | null | undefined) ?? null,
      approvedPhones: approved.recordset.map((r) => r.PhoneNormalized),
      historyImportEnabled:
        history.recordset[0]?.WhatsAppHistoryImportEnabled == null
          ? null
          : Boolean(history.recordset[0].WhatsAppHistoryImportEnabled),
    },
    escalation: esc
      ? { ownerPhone: esc.OwnerPhone, isEnabled: Boolean(esc.IsEnabled) }
      : null,
    integrations: integrations.recordset.map((i) => ({
      type: i.Type,
      status: i.Status as "PENDING" | "ACTIVE" | "INACTIVE" | "ERROR",
      externalReference: i.ExternalReference,
      config: parseConfigJson(i.ConfigJson),
    })),
    ...(contacts ? { contacts } : {}),
    ...(conversations ? { conversations } : {}),
  };
}

export type SnapshotImportResult = {
  mode: SnapshotImportMode;
  counts: ReturnType<typeof snapshotCounts>;
  channelAiSettingApplied: boolean;
  contactsImported: number;
  conversationsImported: number;
  messagesImported: number;
  skippedContactsConversations: boolean;
  /** Supersedes references that could not be resolved (link dropped). */
  supersedesLinksDropped: number;
};

/**
 * Applies a validated snapshot inside ONE transaction. Any failure rolls
 * back everything. Contacts/conversations are always upsert-merged (never
 * deleted), and only when the target workspace already has a WhatsApp
 * channel connection to attach them to.
 */
export async function applyWorkspaceSnapshot(params: {
  businessId: string;
  actorUserId: string;
  snapshot: WorkspaceSnapshot;
  mode: SnapshotImportMode;
}): Promise<SnapshotImportResult> {
  const { businessId, actorUserId, snapshot, mode } = params;
  const now = new Date();

  return withTransaction(async (trx) => {
    const db: Db = trx;

    // Business profile (slug is identity; never overwritten).
    await db.query(
      `UPDATE TblBusiness
       SET Name = @name, Category = @category, CountryCode = @countryCode,
           Locale = @locale, Timezone = @timezone, UpdatedAtUtc = @now
       WHERE BusinessID = @businessId`,
      [
        bid(businessId),
        { name: "name", type: sql.NVarChar(200), value: snapshot.business.name },
        { name: "category", type: sql.NVarChar(100), value: snapshot.business.category },
        { name: "countryCode", type: sql.NVarChar(2), value: snapshot.business.countryCode },
        { name: "locale", type: sql.NVarChar(20), value: snapshot.business.locale },
        { name: "timezone", type: sql.NVarChar(64), value: snapshot.business.timezone },
        { name: "now", type: sql.DateTime2, value: now },
      ],
    );

    if (mode === "replace") {
      // FK-safe order: channel AI settings reference agents; channel
      // connections reference locations; items reference bases.
      await db.query(
        `DELETE FROM TblChannelAiSetting WHERE BusinessID = @businessId`,
        [bid(businessId)],
      );
      // Derived memory referencing the items being replaced goes first,
      // or the item DELETE dies on FKs (embeddings 119 / gap drafts 121)
      // and stale vectors outlive the knowledge they were derived from.
      // OBJECT_ID-guarded: replace must also work before 119/121 land.
      // Gap drafts keep their decision record; only the item link goes.
      await db.query(
        `IF OBJECT_ID(N'dbo.TblKnowledgeEmbedding', N'U') IS NOT NULL
           DELETE FROM TblKnowledgeEmbedding WHERE BusinessID = @businessId;
         IF OBJECT_ID(N'dbo.TblKnowledgeGapDraft', N'U') IS NOT NULL
           UPDATE TblKnowledgeGapDraft SET ApprovedKnowledgeItemID = NULL
           WHERE BusinessID = @businessId
             AND ApprovedKnowledgeItemID IN (
               SELECT KnowledgeItemID FROM TblKnowledgeItem
               WHERE BusinessID = @businessId
             );`,
        [bid(businessId)],
      );
      await db.query(
        `UPDATE TblKnowledgeItem SET SupersedesKnowledgeItemID = NULL
         WHERE BusinessID = @businessId`,
        [bid(businessId)],
      );
      await db.query(
        `DELETE FROM TblKnowledgeItem WHERE BusinessID = @businessId`,
        [bid(businessId)],
      );
      await db.query(
        `DELETE FROM TblKnowledgeBase WHERE BusinessID = @businessId`,
        [bid(businessId)],
      );
      await db.query(`DELETE FROM TblAgent WHERE BusinessID = @businessId`, [
        bid(businessId),
      ]);
      await db.query(
        `UPDATE TblChannelConnection SET LocationID = NULL
         WHERE BusinessID = @businessId`,
        [bid(businessId)],
      );
      await db.query(`DELETE FROM TblLocation WHERE BusinessID = @businessId`, [
        bid(businessId),
      ]);
      await db.query(
        `DELETE FROM TblIntegration WHERE BusinessID = @businessId`,
        [bid(businessId)],
      );
    }

    // Agents (merge: match by name).
    const agentIdByName = new Map<string, string>();
    if (mode === "merge") {
      const existing = await db.query<{ AgentID: string; Name: string }>(
        `SELECT AgentID, Name FROM TblAgent WHERE BusinessID = @businessId`,
        [bid(businessId)],
      );
      for (const r of existing.recordset) agentIdByName.set(r.Name, r.AgentID);
    }
    for (const agent of snapshot.agents) {
      const existingId = agentIdByName.get(agent.name);
      if (existingId) {
        await db.query(
          `UPDATE TblAgent SET RoleTitle=@roleTitle, Language=@language,
             Dialect=@dialect, Tone=@tone, Instructions=@instructions,
             IsActive=@isActive, UpdatedAtUtc=@now
           WHERE BusinessID=@businessId AND AgentID=@agentId`,
          [
            bid(businessId),
            { name: "agentId", type: sql.UniqueIdentifier, value: existingId },
            { name: "roleTitle", type: sql.NVarChar(200), value: agent.roleTitle },
            { name: "language", type: sql.NVarChar(32), value: agent.language },
            { name: "dialect", type: sql.NVarChar(64), value: agent.dialect },
            { name: "tone", type: sql.NVarChar(64), value: agent.tone },
            { name: "instructions", type: sql.NVarChar(sql.MAX), value: agent.instructions },
            { name: "isActive", type: sql.Bit, value: agent.isActive },
            { name: "now", type: sql.DateTime2, value: now },
          ],
        );
      } else {
        const agentId = randomUUID();
        agentIdByName.set(agent.name, agentId);
        await db.query(
          `INSERT INTO TblAgent (AgentID, BusinessID, Name, RoleTitle, Language,
             Dialect, Tone, Instructions, IsActive, CreatedAtUtc, UpdatedAtUtc)
           VALUES (@agentId,@businessId,@name,@roleTitle,@language,@dialect,
             @tone,@instructions,@isActive,@now,@now)`,
          [
            bid(businessId),
            { name: "agentId", type: sql.UniqueIdentifier, value: agentId },
            { name: "name", type: sql.NVarChar(200), value: agent.name },
            { name: "roleTitle", type: sql.NVarChar(200), value: agent.roleTitle },
            { name: "language", type: sql.NVarChar(32), value: agent.language },
            { name: "dialect", type: sql.NVarChar(64), value: agent.dialect },
            { name: "tone", type: sql.NVarChar(64), value: agent.tone },
            { name: "instructions", type: sql.NVarChar(sql.MAX), value: agent.instructions },
            { name: "isActive", type: sql.Bit, value: agent.isActive },
            { name: "now", type: sql.DateTime2, value: now },
          ],
        );
      }
    }

    // Knowledge bases + items (merge: bases by name, items by
    // category+title+version — see identity note below).
    const baseIdByName = new Map<string, string>();
    if (mode === "merge") {
      const existing = await db.query<{ KnowledgeBaseID: string; Name: string }>(
        `SELECT KnowledgeBaseID, Name FROM TblKnowledgeBase WHERE BusinessID = @businessId`,
        [bid(businessId)],
      );
      for (const r of existing.recordset) baseIdByName.set(r.Name, r.KnowledgeBaseID);
    }
    for (const base of snapshot.knowledgeBases) {
      if (baseIdByName.has(base.name)) continue;
      const id = randomUUID();
      baseIdByName.set(base.name, id);
      await db.query(
        `INSERT INTO TblKnowledgeBase (KnowledgeBaseID, BusinessID, Name, IsActive, CreatedAtUtc, UpdatedAtUtc)
         VALUES (@id,@businessId,@name,@isActive,@now,@now)`,
        [
          bid(businessId),
          { name: "id", type: sql.UniqueIdentifier, value: id },
          { name: "name", type: sql.NVarChar(200), value: base.name },
          { name: "isActive", type: sql.Bit, value: base.isActive },
          { name: "now", type: sql.DateTime2, value: now },
        ],
      );
    }
    // Items may reference a base not listed (hand-edited file): create it.
    for (const item of snapshot.knowledgeItems) {
      if (!baseIdByName.has(item.knowledgeBaseName)) {
        const id = randomUUID();
        baseIdByName.set(item.knowledgeBaseName, id);
        await db.query(
          `INSERT INTO TblKnowledgeBase (KnowledgeBaseID, BusinessID, Name, IsActive, CreatedAtUtc, UpdatedAtUtc)
           VALUES (@id,@businessId,@name,1,@now,@now)`,
          [
            bid(businessId),
            { name: "id", type: sql.UniqueIdentifier, value: id },
            { name: "name", type: sql.NVarChar(200), value: item.knowledgeBaseName },
            { name: "now", type: sql.DateTime2, value: now },
          ],
        );
      }
    }
    // Merge identity is category+title+version: version distinguishes a
    // supersede chain (same title, v1 SUPERSEDED + v2 ACTIVE) so both
    // rows restore instead of collapsing into one. A v1 file upgrades to
    // version 1 and matches pre-v2 rows exactly as before.
    const existingItemId = new Map<string, string>();
    const idByRefKey = new Map<string, string>();
    if (mode === "merge") {
      const existing = await db.query<{
        KnowledgeItemID: string; KnowledgeBaseName: string;
        Category: string; Title: string; Version: number | null;
      }>(
        `SELECT i.KnowledgeItemID, b.Name AS KnowledgeBaseName,
                i.Category, i.Title, i.Version
         FROM TblKnowledgeItem i
         INNER JOIN TblKnowledgeBase b
           ON b.KnowledgeBaseID = i.KnowledgeBaseID
         WHERE i.BusinessID = @businessId`,
        [bid(businessId)],
      );
      for (const r of existing.recordset) {
        const version = r.Version ?? 1;
        existingItemId.set(
          `${r.Category}\u0000${r.Title}\u0000${version}`,
          r.KnowledgeItemID,
        );
        const refKey = snapshotKnowledgeItemRefKey({
          knowledgeBaseName: r.KnowledgeBaseName,
          category: r.Category,
          title: r.Title,
          version,
        });
        if (!idByRefKey.has(refKey)) idByRefKey.set(refKey, r.KnowledgeItemID);
      }
    }
    const importedItems: Array<{
      item: (typeof snapshot.knowledgeItems)[number];
      knowledgeItemId: string;
    }> = [];
    const importedRefKeys = new Set<string>();
    for (const item of snapshot.knowledgeItems) {
      const key = `${item.category}\u0000${item.title}\u0000${item.version}`;
      const existingId = existingItemId.get(key);
      const baseId = baseIdByName.get(item.knowledgeBaseName)!;
      const values = knowledgeItemImportValues(item);
      const validityInputs = [
        { name: "status", type: sql.NVarChar(16), value: values.status },
        { name: "version", type: sql.Int, value: values.version },
        { name: "validFromUtc", type: sql.DateTime2, value: values.validFromUtc },
        { name: "validToUtc", type: sql.DateTime2, value: values.validToUtc },
        { name: "reviewAtUtc", type: sql.DateTime2, value: values.reviewAtUtc },
        {
          name: "aliasesJson",
          type: sql.NVarChar(sql.MAX),
          value: values.aliasesJson,
        },
      ];
      // SupersedesKnowledgeItemID is written in a second pass below,
      // once every item (including the predecessor) exists.
      let knowledgeItemId: string;
      if (existingId) {
        knowledgeItemId = existingId;
        await db.query(
          `UPDATE TblKnowledgeItem SET KnowledgeBaseID=@baseId, Content=@content,
             TopicKey=@topicKey, TopicTitle=@topicTitle, IsActive=@isActive,
             Status=@status, Version=@version, ValidFromUtc=@validFromUtc,
             ValidToUtc=@validToUtc, ReviewAtUtc=@reviewAtUtc,
             AliasesJson=@aliasesJson, UpdatedAtUtc=@now
           WHERE BusinessID=@businessId AND KnowledgeItemID=@id`,
          [
            bid(businessId),
            { name: "id", type: sql.UniqueIdentifier, value: existingId },
            { name: "baseId", type: sql.UniqueIdentifier, value: baseId },
            { name: "content", type: sql.NVarChar(sql.MAX), value: item.content },
            { name: "topicKey", type: sql.NVarChar(200), value: item.topicKey },
            { name: "topicTitle", type: sql.NVarChar(300), value: item.topicTitle },
            { name: "isActive", type: sql.Bit, value: item.isActive },
            ...validityInputs,
            { name: "now", type: sql.DateTime2, value: now },
          ],
        );
      } else {
        knowledgeItemId = randomUUID();
        await db.query(
          `INSERT INTO TblKnowledgeItem (KnowledgeItemID, KnowledgeBaseID, BusinessID,
             Category, Title, Content, TopicKey, TopicTitle, IsActive,
             Status, Version, SupersedesKnowledgeItemID, ValidFromUtc,
             ValidToUtc, ReviewAtUtc, AliasesJson, CreatedAtUtc, UpdatedAtUtc)
           VALUES (@id,@baseId,@businessId,@category,@title,@content,@topicKey,
             @topicTitle,@isActive,@status,@version,NULL,@validFromUtc,
             @validToUtc,@reviewAtUtc,@aliasesJson,@now,@now)`,
          [
            bid(businessId),
            { name: "id", type: sql.UniqueIdentifier, value: knowledgeItemId },
            { name: "baseId", type: sql.UniqueIdentifier, value: baseId },
            { name: "category", type: sql.NVarChar(32), value: item.category },
            { name: "title", type: sql.NVarChar(300), value: item.title },
            { name: "content", type: sql.NVarChar(sql.MAX), value: item.content },
            { name: "topicKey", type: sql.NVarChar(200), value: item.topicKey },
            { name: "topicTitle", type: sql.NVarChar(300), value: item.topicTitle },
            { name: "isActive", type: sql.Bit, value: item.isActive },
            ...validityInputs,
            { name: "now", type: sql.DateTime2, value: now },
          ],
        );
      }
      importedItems.push({ item, knowledgeItemId });
      // Imported identity wins over a pre-existing duplicate for link
      // resolution; first imported duplicate wins among themselves.
      const refKey = snapshotKnowledgeItemRefKey(item);
      if (!importedRefKeys.has(refKey)) {
        importedRefKeys.add(refKey);
        idByRefKey.set(refKey, knowledgeItemId);
      }
    }
    const { links: supersedesLinks, dropped: supersedesLinksDropped } =
      resolveSupersedesLinks({ items: importedItems, idByRefKey });
    const supersedesIdByItemId = new Map(
      supersedesLinks.map((link) => [link.knowledgeItemId, link.supersedesId]),
    );
    for (const { knowledgeItemId } of importedItems) {
      await db.query(
        `UPDATE TblKnowledgeItem
         SET SupersedesKnowledgeItemID=@supersedesId, UpdatedAtUtc=@now
         WHERE BusinessID=@businessId AND KnowledgeItemID=@id`,
        [
          bid(businessId),
          { name: "id", type: sql.UniqueIdentifier, value: knowledgeItemId },
          {
            name: "supersedesId",
            type: sql.UniqueIdentifier,
            value: supersedesIdByItemId.get(knowledgeItemId) ?? null,
          },
          { name: "now", type: sql.DateTime2, value: now },
        ],
      );
    }

    // Locations (merge: match by name).
    const locationIdByName = new Map<string, string>();
    if (mode === "merge") {
      const existing = await db.query<{ LocationID: string; Name: string }>(
        `SELECT LocationID, Name FROM TblLocation WHERE BusinessID = @businessId`,
        [bid(businessId)],
      );
      for (const r of existing.recordset) locationIdByName.set(r.Name, r.LocationID);
    }
    for (const loc of snapshot.locations) {
      const existingId = locationIdByName.get(loc.name);
      const inputs = [
        bid(businessId),
        { name: "code", type: sql.NVarChar(64), value: loc.code },
        { name: "timezone", type: sql.NVarChar(64), value: loc.timezone },
        { name: "addressLine", type: sql.NVarChar(300), value: loc.addressLine },
        { name: "city", type: sql.NVarChar(100), value: loc.city },
        { name: "phone", type: sql.NVarChar(32), value: loc.phone },
        { name: "isActive", type: sql.Bit, value: loc.isActive },
        { name: "now", type: sql.DateTime2, value: now },
      ];
      if (existingId) {
        await db.query(
          `UPDATE TblLocation SET Code=@code, Timezone=@timezone,
             AddressLine=@addressLine, City=@city, Phone=@phone,
             IsActive=@isActive, UpdatedAtUtc=@now
           WHERE BusinessID=@businessId AND LocationID=@id`,
          [...inputs, { name: "id", type: sql.UniqueIdentifier, value: existingId }],
        );
      } else {
        await db.query(
          `INSERT INTO TblLocation (LocationID, BusinessID, Name, Code, Timezone,
             AddressLine, City, Phone, IsActive, CreatedAtUtc, UpdatedAtUtc)
           VALUES (@id,@businessId,@name,@code,@timezone,@addressLine,@city,@phone,@isActive,@now,@now)`,
          [
            ...inputs,
            { name: "id", type: sql.UniqueIdentifier, value: randomUUID() },
            { name: "name", type: sql.NVarChar(200), value: loc.name },
          ],
        );
      }
    }

    // Integrations (merge/replace both upsert by type after optional wipe).
    for (const integration of snapshot.integrations) {
      await db.query(
        `MERGE TblIntegration AS target
         USING (SELECT @businessId AS BusinessID, @type AS Type) AS src
           ON target.BusinessID = src.BusinessID AND target.Type = src.Type
         WHEN MATCHED THEN UPDATE SET Status=@status,
           ExternalReference=@externalReference, ConfigJson=@configJson,
           UpdatedAtUtc=@now
         WHEN NOT MATCHED THEN INSERT (IntegrationID, BusinessID, Type, Status,
           ExternalReference, ConfigJson, CreatedAtUtc, UpdatedAtUtc)
           VALUES (@id,@businessId,@type,@status,@externalReference,@configJson,@now,@now);`,
        [
          bid(businessId),
          { name: "id", type: sql.UniqueIdentifier, value: randomUUID() },
          { name: "type", type: sql.NVarChar(64), value: integration.type },
          { name: "status", type: sql.NVarChar(32), value: integration.status },
          { name: "externalReference", type: sql.NVarChar(256), value: integration.externalReference },
          {
            name: "configJson",
            type: sql.NVarChar(sql.MAX),
            value: integration.config ? JSON.stringify(integration.config) : null,
          },
          { name: "now", type: sql.DateTime2, value: now },
        ],
      );
    }

    // Privacy + escalation (single-row settings, upsert).
    if (snapshot.privacy.mode) {
      await db.query(
        `MERGE TblWhatsAppPrivacyMode AS target
         USING (SELECT @businessId AS BusinessID) AS src
           ON target.BusinessID = src.BusinessID
         WHEN MATCHED THEN UPDATE SET Mode=@mode, UpdatedAtUtc=@now
         WHEN NOT MATCHED THEN INSERT (BusinessID, Mode, UpdatedAtUtc)
           VALUES (@businessId,@mode,@now);`,
        [
          bid(businessId),
          { name: "mode", type: sql.VarChar(20), value: snapshot.privacy.mode },
          { name: "now", type: sql.DateTime2, value: now },
        ],
      );
    }
    await db.query(
      `MERGE TblWhatsAppRetentionPreference AS target
       USING (SELECT @businessId AS BusinessID) AS src
         ON target.BusinessID = src.BusinessID
       WHEN MATCHED THEN UPDATE SET RetentionDays=@retentionDays, UpdatedAtUtc=@now
       WHEN NOT MATCHED THEN INSERT (BusinessID, RetentionDays, UpdatedAtUtc)
         VALUES (@businessId,@retentionDays,@now);`,
      [
        bid(businessId),
        { name: "retentionDays", type: sql.Int, value: snapshot.privacy.retentionDays },
        { name: "now", type: sql.DateTime2, value: now },
      ],
    );
    if (mode === "replace") {
      await db.query(
        `DELETE FROM TblWhatsAppApprovedContact WHERE BusinessID = @businessId`,
        [bid(businessId)],
      );
    }
    for (const phone of snapshot.privacy.approvedPhones) {
      await db.query(
        `IF NOT EXISTS (SELECT 1 FROM TblWhatsAppApprovedContact
                        WHERE BusinessID=@businessId AND PhoneNormalized=@phone)
         INSERT INTO TblWhatsAppApprovedContact (BusinessID, PhoneNormalized)
         VALUES (@businessId,@phone)`,
        [
          bid(businessId),
          { name: "phone", type: sql.VarChar(15), value: phone },
        ],
      );
    }

    if (snapshot.escalation) {
      // Verification deliberately reset: owner re-verifies after import.
      await db.query(
        `MERGE TblHumanEscalationSetting AS target
         USING (SELECT @businessId AS BusinessID) AS src
           ON target.BusinessID = src.BusinessID
         WHEN MATCHED THEN UPDATE SET OwnerPhone=@ownerPhone, IsEnabled=@isEnabled,
           PhoneVerifiedAtUtc=NULL, VerificationHash=NULL,
           VerificationExpiresAtUtc=NULL, VerificationRequestedAtUtc=NULL,
           VerificationAttempts=0, UpdatedAtUtc=@now
         WHEN NOT MATCHED THEN INSERT (BusinessID, OwnerPhone, IsEnabled, CreatedAtUtc, UpdatedAtUtc)
           VALUES (@businessId,@ownerPhone,@isEnabled,@now,@now);`,
        [
          bid(businessId),
          { name: "ownerPhone", type: sql.NVarChar(20), value: snapshot.escalation.ownerPhone },
          { name: "isEnabled", type: sql.Bit, value: snapshot.escalation.isEnabled },
          { name: "now", type: sql.DateTime2, value: now },
        ],
      );
    }

    // Channel AI setting: only if a WhatsApp connection + agent exist here.
    let channelAiSettingApplied = false;
    const connection = await db.query<{ ChannelConnectionID: string }>(
      `SELECT TOP 1 ChannelConnectionID FROM TblChannelConnection
       WHERE BusinessID=@businessId AND Channel=N'WHATSAPP' AND Provider=N'BAILEYS'
       ORDER BY CreatedAtUtc ASC`,
      [bid(businessId)],
    );
    const connectionId = connection.recordset[0]?.ChannelConnectionID;
    if (snapshot.channelAiSetting && connectionId) {
      let agentId = snapshot.channelAiSetting.agentName
        ? agentIdByName.get(snapshot.channelAiSetting.agentName)
        : undefined;
      if (!agentId && mode === "merge") {
        const anyAgent = await db.query<{ AgentID: string }>(
          `SELECT TOP 1 AgentID FROM TblAgent WHERE BusinessID=@businessId AND IsActive=1 ORDER BY Name`,
          [bid(businessId)],
        );
        agentId = anyAgent.recordset[0]?.AgentID;
      }
      if (agentId) {
        await db.query(
          `MERGE TblChannelAiSetting AS target
           USING (SELECT @connectionId AS ChannelConnectionID) AS src
             ON target.ChannelConnectionID = src.ChannelConnectionID
           WHEN MATCHED THEN UPDATE SET AgentID=@agentId,
             AutoReplyEnabled=@autoReplyEnabled,
             EnabledAtUtc=CASE WHEN @autoReplyEnabled=1 THEN COALESCE(target.EnabledAtUtc,@now) ELSE NULL END,
             DebounceMs=@debounceMs,
             HumanTakeoverResumePolicy=@policy, UpdatedAtUtc=@now
           WHEN NOT MATCHED THEN INSERT (ChannelAiSettingID, BusinessID,
             ChannelConnectionID, AgentID, AutoReplyEnabled, EnabledAtUtc,
             DebounceMs, HumanTakeoverResumePolicy, CreatedAtUtc, UpdatedAtUtc)
             VALUES (@id,@businessId,@connectionId,@agentId,@autoReplyEnabled,
             CASE WHEN @autoReplyEnabled=1 THEN @now ELSE NULL END,
             @debounceMs,@policy,@now,@now);`,
          [
            bid(businessId),
            { name: "id", type: sql.UniqueIdentifier, value: randomUUID() },
            { name: "connectionId", type: sql.UniqueIdentifier, value: connectionId },
            { name: "agentId", type: sql.UniqueIdentifier, value: agentId },
            { name: "autoReplyEnabled", type: sql.Bit, value: snapshot.channelAiSetting.autoReplyEnabled },
            { name: "debounceMs", type: sql.Int, value: snapshot.channelAiSetting.debounceMs },
            { name: "policy", type: sql.NVarChar(64), value: snapshot.channelAiSetting.humanTakeoverResumePolicy },
            { name: "now", type: sql.DateTime2, value: now },
          ],
        );
        channelAiSettingApplied = true;
      }
    }
    if (snapshot.privacy.historyImportEnabled != null && connectionId) {
      await db.query(
        `UPDATE TblChannelConnection SET WhatsAppHistoryImportEnabled=@enabled
         WHERE BusinessID=@businessId AND ChannelConnectionID=@connectionId`,
        [
          bid(businessId),
          { name: "connectionId", type: sql.UniqueIdentifier, value: connectionId },
          { name: "enabled", type: sql.Bit, value: snapshot.privacy.historyImportEnabled },
        ],
      );
    }

    // Contacts / conversations: upsert-merge only, needs a connection.
    let contactsImported = 0;
    let conversationsImported = 0;
    let messagesImported = 0;
    const wantsContacts = (snapshot.contacts?.length ?? 0) > 0;
    const wantsConversations = (snapshot.conversations?.length ?? 0) > 0;
    const skippedContactsConversations =
      (wantsContacts || wantsConversations) && !connectionId;

    if (connectionId && (wantsContacts || wantsConversations)) {
      const contactIdByKey = new Map<string, string>();
      const existingContacts = await db.query<{
        ContactID: string; ExternalContactKey: string;
      }>(
        `SELECT ContactID, ExternalContactKey FROM TblContact
         WHERE BusinessID=@businessId AND ChannelConnectionID=@connectionId`,
        [
          bid(businessId),
          { name: "connectionId", type: sql.UniqueIdentifier, value: connectionId },
        ],
      );
      for (const r of existingContacts.recordset) {
        contactIdByKey.set(r.ExternalContactKey, r.ContactID);
      }
      const ensureContact = async (
        key: string,
        displayName: string | null,
        phone: string | null,
      ): Promise<string> => {
        const existing = contactIdByKey.get(key);
        if (existing) return existing;
        const id = randomUUID();
        contactIdByKey.set(key, id);
        await db.query(
          `INSERT INTO TblContact (ContactID, BusinessID, ChannelConnectionID,
             ExternalContactKey, DisplayName, PhoneNormalized, CreatedAtUtc, UpdatedAtUtc)
           VALUES (@id,@businessId,@connectionId,@key,@displayName,@phone,@now,@now)`,
          [
            bid(businessId),
            { name: "id", type: sql.UniqueIdentifier, value: id },
            { name: "connectionId", type: sql.UniqueIdentifier, value: connectionId },
            { name: "key", type: sql.NVarChar(256), value: key },
            { name: "displayName", type: sql.NVarChar(200), value: displayName },
            { name: "phone", type: sql.NVarChar(32), value: phone },
            { name: "now", type: sql.DateTime2, value: now },
          ],
        );
        contactsImported += 1;
        return id;
      };

      for (const contact of snapshot.contacts ?? []) {
        await ensureContact(
          contact.externalContactKey,
          contact.displayName,
          contact.phoneNormalized,
        );
      }

      for (const conversation of snapshot.conversations ?? []) {
        const contactId = await ensureContact(
          conversation.contactExternalKey,
          null,
          null,
        );
        const existingConv = await db.query<{ ConversationID: string }>(
          `SELECT ConversationID FROM TblConversation
           WHERE BusinessID=@businessId AND ChannelConnectionID=@connectionId
             AND ContactID=@contactId`,
          [
            bid(businessId),
            { name: "connectionId", type: sql.UniqueIdentifier, value: connectionId },
            { name: "contactId", type: sql.UniqueIdentifier, value: contactId },
          ],
        );
        let conversationId = existingConv.recordset[0]?.ConversationID;
        if (!conversationId) {
          conversationId = randomUUID();
          await db.query(
            `INSERT INTO TblConversation (ConversationID, BusinessID,
               ChannelConnectionID, ContactID, Status, CreatedAtUtc, UpdatedAtUtc)
             VALUES (@id,@businessId,@connectionId,@contactId,@status,@now,@now)`,
            [
              bid(businessId),
              { name: "id", type: sql.UniqueIdentifier, value: conversationId },
              { name: "connectionId", type: sql.UniqueIdentifier, value: connectionId },
              { name: "contactId", type: sql.UniqueIdentifier, value: contactId },
              { name: "status", type: sql.NVarChar(32), value: conversation.status },
              { name: "now", type: sql.DateTime2, value: now },
            ],
          );
          conversationsImported += 1;
        }
        for (const message of conversation.messages) {
          const inserted = await db.query(
            `IF NOT EXISTS (SELECT 1 FROM TblMessage
                            WHERE ChannelConnectionID=@connectionId
                              AND ProviderMessageID=@providerMessageId)
             INSERT INTO TblMessage (MessageID, BusinessID, ConversationID,
               ChannelConnectionID, ContactID, Direction, Provider,
               ProviderMessageID, ContentType, TextContent,
               ProviderTimestampUtc, ReceivedAtUtc, CreatedAtUtc)
             VALUES (@id,@businessId,@conversationId,@connectionId,@contactId,
               @direction,@provider,@providerMessageId,@contentType,@textContent,
               @providerTimestampUtc,@receivedAtUtc,@now)`,
            [
              bid(businessId),
              { name: "id", type: sql.UniqueIdentifier, value: randomUUID() },
              { name: "conversationId", type: sql.UniqueIdentifier, value: conversationId },
              { name: "connectionId", type: sql.UniqueIdentifier, value: connectionId },
              { name: "contactId", type: sql.UniqueIdentifier, value: contactId },
              { name: "direction", type: sql.NVarChar(16), value: message.direction },
              { name: "provider", type: sql.NVarChar(32), value: message.provider },
              { name: "providerMessageId", type: sql.NVarChar(256), value: message.providerMessageId },
              { name: "contentType", type: sql.NVarChar(32), value: message.contentType },
              { name: "textContent", type: sql.NVarChar(sql.MAX), value: message.textContent },
              {
                name: "providerTimestampUtc",
                type: sql.DateTime2,
                value: message.providerTimestampUtc
                  ? new Date(message.providerTimestampUtc)
                  : null,
              },
              {
                name: "receivedAtUtc",
                type: sql.DateTime2,
                value: new Date(message.receivedAtUtc),
              },
              { name: "now", type: sql.DateTime2, value: now },
            ],
          );
          messagesImported += inserted.rowsAffected[0] ?? 0;
        }
      }
    }

    await writeAuditEvent(
      {
        businessId,
        actorUserId,
        action: "workspace_snapshot.imported",
        entityType: "business",
        entityId: businessId,
        metadata: {
          mode,
          counts: snapshotCounts(snapshot),
          channelAiSettingApplied,
          contactsImported,
          conversationsImported,
          messagesImported,
          skippedContactsConversations,
          supersedesLinksDropped,
        },
      },
      trx,
    );

    return {
      mode,
      counts: snapshotCounts(snapshot),
      channelAiSettingApplied,
      contactsImported,
      conversationsImported,
      messagesImported,
      skippedContactsConversations,
      supersedesLinksDropped,
    };
  });
}
