import { randomUUID } from "node:crypto";

import type { KnowledgeCategory } from "@/constants/knowledge";
import { query, sql, type TransactionClient } from "@/lib/db";
import { normalizeUuid } from "@/lib/ids/uuid";
import type {
  KnowledgeBase,
  KnowledgeItem,
  KnowledgeItemStatus,
} from "@/types/domain";

import { parseAliasesJson, serializeAliases } from "./validity";

type KnowledgeBaseRow = {
  KnowledgeBaseID: string;
  BusinessID: string;
  Name: string;
  IsActive: boolean;
  CreatedAtUtc: Date;
  UpdatedAtUtc: Date;
};

type KnowledgeItemRow = {
  KnowledgeItemID: string;
  KnowledgeBaseID: string;
  BusinessID: string;
  Category: string;
  Title: string;
  Content: string;
  TopicKey: string | null;
  TopicTitle: string | null;
  IsActive: boolean;
  Status: string | null;
  Version: number | null;
  SupersedesKnowledgeItemID: string | null;
  ValidFromUtc: Date | null;
  ValidToUtc: Date | null;
  ReviewAtUtc: Date | null;
  AliasesJson: string | null;
  CreatedAtUtc: Date;
  UpdatedAtUtc: Date;
};

function db(trx?: TransactionClient) {
  return {
    query: trx?.query.bind(trx) ?? query,
  };
}

function mapBase(row: KnowledgeBaseRow): KnowledgeBase {
  return {
    knowledgeBaseId: normalizeUuid(row.KnowledgeBaseID),
    businessId: normalizeUuid(row.BusinessID),
    name: row.Name,
    isActive: Boolean(row.IsActive),
    createdAtUtc: row.CreatedAtUtc,
    updatedAtUtc: row.UpdatedAtUtc,
  };
}

function mapItem(row: KnowledgeItemRow): KnowledgeItem {
  return {
    knowledgeItemId: normalizeUuid(row.KnowledgeItemID),
    knowledgeBaseId: normalizeUuid(row.KnowledgeBaseID),
    businessId: normalizeUuid(row.BusinessID),
    category: row.Category as KnowledgeCategory,
    title: row.Title,
    content: row.Content,
    topicKey: row.TopicKey,
    topicTitle: row.TopicTitle,
    isActive: Boolean(row.IsActive),
    status: (row.Status ?? "ACTIVE") as KnowledgeItemStatus,
    version: row.Version ?? 1,
    supersedesId: row.SupersedesKnowledgeItemID
      ? normalizeUuid(row.SupersedesKnowledgeItemID)
      : null,
    validFromUtc: row.ValidFromUtc ?? null,
    validToUtc: row.ValidToUtc ?? null,
    reviewAtUtc: row.ReviewAtUtc ?? null,
    aliases: parseAliasesJson(row.AliasesJson),
    createdAtUtc: row.CreatedAtUtc,
    updatedAtUtc: row.UpdatedAtUtc,
  };
}

export async function findDefaultKnowledgeBase(
  params: {
    businessId: string;
  },
  trx?: TransactionClient,
): Promise<KnowledgeBase | null> {
  const result = await db(trx).query<KnowledgeBaseRow>(
    `SELECT TOP 1 KnowledgeBaseID, BusinessID, Name, IsActive, CreatedAtUtc, UpdatedAtUtc
     FROM TblKnowledgeBase
     WHERE BusinessID = @businessId
     ORDER BY CreatedAtUtc ASC`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
    ],
  );
  const row = result.recordset[0];
  return row ? mapBase(row) : null;
}

export async function createKnowledgeBase(
  params: {
    businessId: string;
    name: string;
  },
  trx?: TransactionClient,
): Promise<KnowledgeBase> {
  const knowledgeBaseId = randomUUID();
  const now = new Date();

  await db(trx).query(
    `INSERT INTO TblKnowledgeBase (
      KnowledgeBaseID, BusinessID, Name, IsActive, CreatedAtUtc, UpdatedAtUtc
    ) VALUES (
      @knowledgeBaseId, @businessId, @name, 1, @createdAtUtc, @updatedAtUtc
    )`,
    [
      {
        name: "knowledgeBaseId",
        type: sql.UniqueIdentifier,
        value: knowledgeBaseId,
      },
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      { name: "name", type: sql.NVarChar(200), value: params.name },
      { name: "createdAtUtc", type: sql.DateTime2, value: now },
      { name: "updatedAtUtc", type: sql.DateTime2, value: now },
    ],
  );

  return {
    knowledgeBaseId,
    businessId: params.businessId,
    name: params.name,
    isActive: true,
    createdAtUtc: now,
    updatedAtUtc: now,
  };
}

export async function listKnowledgeItems(
  params: {
    businessId: string;
    includeInactive?: boolean;
  },
  trx?: TransactionClient,
): Promise<KnowledgeItem[]> {
  const includeInactive = params.includeInactive ?? false;
  const result = await db(trx).query<KnowledgeItemRow>(
    `SELECT KnowledgeItemID, KnowledgeBaseID, BusinessID, Category, Title, Content, TopicKey, TopicTitle,
            IsActive, Status, Version, SupersedesKnowledgeItemID,
            ValidFromUtc, ValidToUtc, ReviewAtUtc, AliasesJson,
            CreatedAtUtc, UpdatedAtUtc
     FROM TblKnowledgeItem
     WHERE BusinessID = @businessId
       AND (@includeInactive = 1 OR IsActive = 1)
     ORDER BY Category, Title`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      { name: "includeInactive", type: sql.Bit, value: includeInactive },
    ],
  );
  return result.recordset.map(mapItem);
}

export async function getKnowledgeItem(
  params: {
    businessId: string;
    knowledgeItemId: string;
  },
  trx?: TransactionClient,
): Promise<KnowledgeItem | null> {
  const result = await db(trx).query<KnowledgeItemRow>(
    `SELECT KnowledgeItemID, KnowledgeBaseID, BusinessID, Category, Title, Content, TopicKey, TopicTitle,
            IsActive, Status, Version, SupersedesKnowledgeItemID,
            ValidFromUtc, ValidToUtc, ReviewAtUtc, AliasesJson,
            CreatedAtUtc, UpdatedAtUtc
     FROM TblKnowledgeItem
     WHERE BusinessID = @businessId AND KnowledgeItemID = @knowledgeItemId`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      {
        name: "knowledgeItemId",
        type: sql.UniqueIdentifier,
        value: params.knowledgeItemId,
      },
    ],
  );
  const row = result.recordset[0];
  return row ? mapItem(row) : null;
}

/** Lock a knowledge row for stale-safe MERGE/CONFLICT apply. */
export async function lockKnowledgeItemForUpdate(
  params: {
    businessId: string;
    knowledgeItemId: string;
  },
  trx: TransactionClient,
): Promise<KnowledgeItem | null> {
  const result = await trx.query<KnowledgeItemRow>(
    `SELECT KnowledgeItemID, KnowledgeBaseID, BusinessID, Category, Title, Content, TopicKey, TopicTitle,
            IsActive, Status, Version, SupersedesKnowledgeItemID,
            ValidFromUtc, ValidToUtc, ReviewAtUtc, AliasesJson,
            CreatedAtUtc, UpdatedAtUtc
     FROM TblKnowledgeItem WITH (UPDLOCK, HOLDLOCK, ROWLOCK)
     WHERE BusinessID = @businessId AND KnowledgeItemID = @knowledgeItemId`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      {
        name: "knowledgeItemId",
        type: sql.UniqueIdentifier,
        value: params.knowledgeItemId,
      },
    ],
  );
  const row = result.recordset[0];
  return row ? mapItem(row) : null;
}

export async function createKnowledgeItem(
  params: {
    businessId: string;
    knowledgeBaseId: string;
    category: KnowledgeCategory;
    title: string;
    content: string;
    topicKey?: string | null;
    topicTitle?: string | null;
    isActive?: boolean;
    status?: KnowledgeItemStatus;
    version?: number;
    supersedesId?: string | null;
    validFromUtc?: Date | null;
    validToUtc?: Date | null;
    reviewAtUtc?: Date | null;
    aliases?: string[];
  },
  trx?: TransactionClient,
): Promise<KnowledgeItem> {
  const knowledgeItemId = randomUUID();
  const now = new Date();
  const isActive = params.isActive ?? true;
  const status = params.status ?? "ACTIVE";
  const version = params.version ?? 1;

  await db(trx).query(
    `INSERT INTO TblKnowledgeItem (
      KnowledgeItemID, KnowledgeBaseID, BusinessID, Category, Title, Content, TopicKey, TopicTitle,
      IsActive, Status, Version, SupersedesKnowledgeItemID,
      ValidFromUtc, ValidToUtc, ReviewAtUtc, AliasesJson,
      CreatedAtUtc, UpdatedAtUtc
    ) VALUES (
      @knowledgeItemId, @knowledgeBaseId, @businessId, @category, @title, @content, @topicKey, @topicTitle,
      @isActive, @status, @version, @supersedesId,
      @validFromUtc, @validToUtc, @reviewAtUtc, @aliasesJson,
      @createdAtUtc, @updatedAtUtc
    )`,
    [
      {
        name: "knowledgeItemId",
        type: sql.UniqueIdentifier,
        value: knowledgeItemId,
      },
      {
        name: "knowledgeBaseId",
        type: sql.UniqueIdentifier,
        value: params.knowledgeBaseId,
      },
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      { name: "category", type: sql.NVarChar(32), value: params.category },
      { name: "title", type: sql.NVarChar(300), value: params.title },
      {
        name: "content",
        type: sql.NVarChar(sql.MAX),
        value: params.content,
      },
      { name: "topicKey", type: sql.NVarChar(200), value: params.topicKey ?? null },
      { name: "topicTitle", type: sql.NVarChar(300), value: params.topicTitle ?? null },
      { name: "isActive", type: sql.Bit, value: isActive },
      { name: "status", type: sql.NVarChar(16), value: status },
      { name: "version", type: sql.Int, value: version },
      {
        name: "supersedesId",
        type: sql.UniqueIdentifier,
        value: params.supersedesId ?? null,
      },
      {
        name: "validFromUtc",
        type: sql.DateTime2,
        value: params.validFromUtc ?? null,
      },
      {
        name: "validToUtc",
        type: sql.DateTime2,
        value: params.validToUtc ?? null,
      },
      {
        name: "reviewAtUtc",
        type: sql.DateTime2,
        value: params.reviewAtUtc ?? null,
      },
      {
        name: "aliasesJson",
        type: sql.NVarChar(sql.MAX),
        value: serializeAliases(params.aliases),
      },
      { name: "createdAtUtc", type: sql.DateTime2, value: now },
      { name: "updatedAtUtc", type: sql.DateTime2, value: now },
    ],
  );

  return {
    knowledgeItemId,
    knowledgeBaseId: params.knowledgeBaseId,
    businessId: params.businessId,
    category: params.category,
    title: params.title,
    content: params.content,
    topicKey: params.topicKey ?? null,
    topicTitle: params.topicTitle ?? null,
    isActive,
    status,
    version,
    supersedesId: params.supersedesId ?? null,
    validFromUtc: params.validFromUtc ?? null,
    validToUtc: params.validToUtc ?? null,
    reviewAtUtc: params.reviewAtUtc ?? null,
    aliases: parseAliasesJson(serializeAliases(params.aliases)),
    createdAtUtc: now,
    updatedAtUtc: now,
  };
}

export async function updateKnowledgeItem(
  params: {
    businessId: string;
    knowledgeItemId: string;
    category?: KnowledgeCategory;
    title?: string;
    content?: string;
    topicKey?: string | null;
    topicTitle?: string | null;
    isActive?: boolean;
    status?: KnowledgeItemStatus;
    supersedesId?: string | null;
    validFromUtc?: Date | null;
    validToUtc?: Date | null;
    reviewAtUtc?: Date | null;
    aliases?: string[];
  },
  trx?: TransactionClient,
): Promise<KnowledgeItem | null> {
  const existing = await getKnowledgeItem(
    {
      businessId: params.businessId,
      knowledgeItemId: params.knowledgeItemId,
    },
    trx,
  );
  if (!existing) {
    return null;
  }

  const next = {
    category: params.category ?? existing.category,
    title: params.title ?? existing.title,
    content: params.content ?? existing.content,
    topicKey: params.topicKey === undefined ? existing.topicKey : params.topicKey,
    topicTitle: params.topicTitle === undefined ? existing.topicTitle : params.topicTitle,
    isActive: params.isActive ?? existing.isActive,
    status: params.status ?? existing.status ?? "ACTIVE",
    supersedesId:
      params.supersedesId === undefined
        ? existing.supersedesId ?? null
        : params.supersedesId,
    validFromUtc:
      params.validFromUtc === undefined
        ? existing.validFromUtc ?? null
        : params.validFromUtc,
    validToUtc:
      params.validToUtc === undefined
        ? existing.validToUtc ?? null
        : params.validToUtc,
    reviewAtUtc:
      params.reviewAtUtc === undefined
        ? existing.reviewAtUtc ?? null
        : params.reviewAtUtc,
    aliases: parseAliasesJson(
      serializeAliases(params.aliases ?? existing.aliases ?? []),
    ),
    // Every edit is a new revision of the same row; a superseding row
    // starts at superseded.version + 1 (see service.createItem).
    version: (existing.version ?? 1) + 1,
  };
  const now = new Date();

  await db(trx).query(
    `UPDATE TblKnowledgeItem
     SET Category = @category,
         Title = @title,
         Content = @content,
         TopicKey = @topicKey,
         TopicTitle = @topicTitle,
         IsActive = @isActive,
         Status = @status,
         Version = @version,
         SupersedesKnowledgeItemID = @supersedesId,
         ValidFromUtc = @validFromUtc,
         ValidToUtc = @validToUtc,
         ReviewAtUtc = @reviewAtUtc,
         AliasesJson = @aliasesJson,
         UpdatedAtUtc = @updatedAtUtc
     WHERE BusinessID = @businessId AND KnowledgeItemID = @knowledgeItemId`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      {
        name: "knowledgeItemId",
        type: sql.UniqueIdentifier,
        value: params.knowledgeItemId,
      },
      { name: "category", type: sql.NVarChar(32), value: next.category },
      { name: "title", type: sql.NVarChar(300), value: next.title },
      {
        name: "content",
        type: sql.NVarChar(sql.MAX),
        value: next.content,
      },
      { name: "topicKey", type: sql.NVarChar(200), value: next.topicKey },
      { name: "topicTitle", type: sql.NVarChar(300), value: next.topicTitle },
      { name: "isActive", type: sql.Bit, value: next.isActive },
      { name: "status", type: sql.NVarChar(16), value: next.status },
      { name: "version", type: sql.Int, value: next.version },
      {
        name: "supersedesId",
        type: sql.UniqueIdentifier,
        value: next.supersedesId,
      },
      { name: "validFromUtc", type: sql.DateTime2, value: next.validFromUtc },
      { name: "validToUtc", type: sql.DateTime2, value: next.validToUtc },
      { name: "reviewAtUtc", type: sql.DateTime2, value: next.reviewAtUtc },
      {
        name: "aliasesJson",
        type: sql.NVarChar(sql.MAX),
        value: serializeAliases(next.aliases),
      },
      { name: "updatedAtUtc", type: sql.DateTime2, value: now },
    ],
  );

  return { ...existing, ...next, updatedAtUtc: now };
}

/**
 * Items the owner should review soon: active ACTIVE rows expiring within
 * `withinDays` (already-expired included, they still need a decision) or
 * whose reviewAtUtc is due within the same horizon. Read-only; sending
 * any alert is the caller's job. Mirrors selectItemsDueForReview.
 */
export async function listKnowledgeItemsDueForReview(
  params: {
    businessId: string;
    now?: Date;
    withinDays?: number;
  },
  trx?: TransactionClient,
): Promise<KnowledgeItem[]> {
  const now = params.now ?? new Date();
  const withinDays = params.withinDays ?? 14;
  const horizon = new Date(now.getTime() + withinDays * 24 * 60 * 60 * 1000);
  const result = await db(trx).query<KnowledgeItemRow>(
    `SELECT KnowledgeItemID, KnowledgeBaseID, BusinessID, Category, Title, Content, TopicKey, TopicTitle,
            IsActive, Status, Version, SupersedesKnowledgeItemID,
            ValidFromUtc, ValidToUtc, ReviewAtUtc, AliasesJson,
            CreatedAtUtc, UpdatedAtUtc
     FROM TblKnowledgeItem
     WHERE BusinessID = @businessId
       AND IsActive = 1
       AND Status = N'ACTIVE'
       AND (
         (ValidToUtc IS NOT NULL AND ValidToUtc <= @horizon)
         OR (ReviewAtUtc IS NOT NULL AND ReviewAtUtc <= @horizon)
       )
     ORDER BY
       CASE
         WHEN ValidToUtc IS NOT NULL
           AND (ReviewAtUtc IS NULL OR ValidToUtc <= ReviewAtUtc)
         THEN ValidToUtc
         ELSE ReviewAtUtc
       END ASC`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      { name: "horizon", type: sql.DateTime2, value: horizon },
    ],
  );
  return result.recordset.map(mapItem);
}
