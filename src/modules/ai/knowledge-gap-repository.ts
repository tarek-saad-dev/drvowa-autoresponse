/**
 * Milestone 5 — persistence for knowledge-gap events and drafts
 * (TblKnowledgeGapEvent / TblKnowledgeGapDraft, migration 121, prepared
 * not applied). Every statement is tenant-filtered by BusinessID in SQL.
 * Only the normalized/redacted question is ever written (see
 * knowledge-gap.ts); there is no column that could hold raw customer
 * text or a contact identity.
 */

import { randomUUID } from "node:crypto";

import { query, sql, type QueryInput } from "@/lib/db";
import { normalizeUuid } from "@/lib/ids/uuid";
import type { KnowledgeCategory } from "@/constants/knowledge";

import {
  isGapEventType,
  type GapCause,
  type GapDraftProposal,
  type KnowledgeGapEvent,
} from "./knowledge-gap";

/** Injectable DB seam for tests; defaults to the shared pool. */
export interface KnowledgeGapDbDeps {
  query: <T = Record<string, unknown>>(
    text: string,
    inputs?: QueryInput[],
  ) => Promise<{ recordset: T[]; rowsAffected: number[] }>;
}

// Lazy wrapper: importing this module must not touch the DB layer.
const defaultDeps: KnowledgeGapDbDeps = {
  query: (text, inputs) => query(text, inputs),
};

const businessInput = (businessId: string): QueryInput => ({
  name: "businessId",
  type: sql.UniqueIdentifier,
  value: businessId,
});

export async function insertKnowledgeGapEvent(
  params: {
    businessId: string;
    conversationId: string | null;
    eventType: KnowledgeGapEvent["eventType"];
    normalizedQuestion: string;
    questionHash: string;
    bestKeywordScore?: number | null;
    bestVectorSimilarity?: number | null;
    selectedCount: number;
    selectionMode?: string | null;
    reason?: string | null;
  },
  deps: KnowledgeGapDbDeps = defaultDeps,
): Promise<void> {
  await deps.query(
    `INSERT INTO dbo.TblKnowledgeGapEvent
       (GapEventID, BusinessID, ConversationID, EventType,
        NormalizedQuestion, QuestionHash, BestKeywordScore,
        BestVectorSimilarity, SelectedCount, SelectionMode, Reason)
     VALUES
       (@gapEventId, @businessId, @conversationId, @eventType,
        @normalizedQuestion, @questionHash, @bestKeywordScore,
        @bestVectorSimilarity, @selectedCount, @selectionMode, @reason)`,
    [
      { name: "gapEventId", type: sql.UniqueIdentifier, value: randomUUID() },
      businessInput(params.businessId),
      {
        name: "conversationId",
        type: sql.UniqueIdentifier,
        value: params.conversationId,
      },
      { name: "eventType", type: sql.NVarChar(32), value: params.eventType },
      {
        name: "normalizedQuestion",
        type: sql.NVarChar(240),
        value: params.normalizedQuestion.slice(0, 240),
      },
      { name: "questionHash", type: sql.Char(64), value: params.questionHash },
      {
        name: "bestKeywordScore",
        type: sql.Int,
        value: params.bestKeywordScore ?? null,
      },
      {
        name: "bestVectorSimilarity",
        type: sql.Decimal(6, 5),
        value: params.bestVectorSimilarity ?? null,
      },
      { name: "selectedCount", type: sql.Int, value: params.selectedCount },
      {
        name: "selectionMode",
        type: sql.NVarChar(32),
        value: params.selectionMode ?? null,
      },
      {
        name: "reason",
        type: sql.NVarChar(64),
        value: params.reason?.slice(0, 64) ?? null,
      },
    ],
  );
}

type GapEventRow = {
  GapEventID: string;
  BusinessID: string;
  ConversationID: string | null;
  EventType: string;
  NormalizedQuestion: string;
  QuestionHash: string;
  BestKeywordScore: number | null;
  BestVectorSimilarity: number | null;
  SelectedCount: number;
  SelectionMode: string | null;
  Reason: string | null;
  CreatedAtUtc: Date;
};

function mapEvent(row: GapEventRow): KnowledgeGapEvent | null {
  if (!isGapEventType(row.EventType)) return null;
  return {
    id: normalizeUuid(row.GapEventID),
    businessId: normalizeUuid(row.BusinessID),
    conversationId: row.ConversationID
      ? normalizeUuid(row.ConversationID)
      : null,
    eventType: row.EventType,
    normalizedQuestion: row.NormalizedQuestion,
    questionHash: row.QuestionHash,
    bestKeywordScore: row.BestKeywordScore,
    bestVectorSimilarity:
      row.BestVectorSimilarity == null
        ? null
        : Number(row.BestVectorSimilarity),
    selectedCount: Number(row.SelectedCount),
    selectionMode: row.SelectionMode,
    reason: row.Reason,
    createdAtUtc: row.CreatedAtUtc,
  };
}

/** Gap events for one tenant inside a window, oldest first for clustering. */
export async function listKnowledgeGapEvents(
  params: { businessId: string; sinceUtc: Date; untilUtc?: Date; limit?: number },
  deps: KnowledgeGapDbDeps = defaultDeps,
): Promise<KnowledgeGapEvent[]> {
  const limit = Math.min(5000, Math.max(1, params.limit ?? 2000));
  const result = await deps.query<GapEventRow>(
    `SELECT TOP (${limit}) GapEventID, BusinessID, ConversationID, EventType,
            NormalizedQuestion, QuestionHash, BestKeywordScore,
            BestVectorSimilarity, SelectedCount, SelectionMode, Reason,
            CreatedAtUtc
     FROM dbo.TblKnowledgeGapEvent
     WHERE BusinessID = @businessId
       AND CreatedAtUtc >= @sinceUtc
       AND (@untilUtc IS NULL OR CreatedAtUtc < @untilUtc)
     ORDER BY CreatedAtUtc ASC`,
    [
      businessInput(params.businessId),
      { name: "sinceUtc", type: sql.DateTime2, value: params.sinceUtc },
      {
        name: "untilUtc",
        type: sql.DateTime2,
        value: params.untilUtc ?? null,
      },
    ],
  );
  return result.recordset
    .map(mapEvent)
    .filter((event): event is KnowledgeGapEvent => event !== null)
    .filter(
      (event) =>
        normalizeUuid(event.businessId) === normalizeUuid(params.businessId),
    );
}

// ---------------------------------------------------------------------------
// Drafts
// ---------------------------------------------------------------------------

export type KnowledgeGapDraftStatus = "PENDING" | "APPROVED" | "REJECTED";

export type KnowledgeGapDraft = {
  id: string;
  businessId: string;
  clusterKey: string;
  title: string;
  content: string;
  category: KnowledgeCategory;
  aliases: string[];
  cause: GapCause;
  volume: number;
  priorityScore: number;
  status: KnowledgeGapDraftStatus;
  approvedKnowledgeItemId: string | null;
  reviewedByUserId: string | null;
  reviewedAtUtc: Date | null;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

type GapDraftRow = {
  DraftID: string;
  BusinessID: string;
  ClusterKey: string;
  Title: string;
  Content: string;
  Category: string;
  AliasesJson: string | null;
  Cause: string;
  Volume: number;
  PriorityScore: number;
  Status: string;
  ApprovedKnowledgeItemID: string | null;
  ReviewedByUserID: string | null;
  ReviewedAtUtc: Date | null;
  CreatedAtUtc: Date;
  UpdatedAtUtc: Date;
};

const DRAFT_COLUMNS = `DraftID, BusinessID, ClusterKey, Title, Content,
  Category, AliasesJson, Cause, Volume, PriorityScore, Status,
  ApprovedKnowledgeItemID, ReviewedByUserID, ReviewedAtUtc,
  CreatedAtUtc, UpdatedAtUtc`;

function mapDraft(row: GapDraftRow): KnowledgeGapDraft {
  let aliases: string[] = [];
  try {
    const parsed: unknown = row.AliasesJson ? JSON.parse(row.AliasesJson) : [];
    if (Array.isArray(parsed)) {
      aliases = parsed.filter(
        (entry): entry is string => typeof entry === "string",
      );
    }
  } catch {
    aliases = [];
  }
  return {
    id: normalizeUuid(row.DraftID),
    businessId: normalizeUuid(row.BusinessID),
    clusterKey: row.ClusterKey.trim(),
    title: row.Title,
    content: row.Content,
    category: row.Category as KnowledgeCategory,
    aliases,
    cause: row.Cause as GapCause,
    volume: Number(row.Volume),
    priorityScore: Number(row.PriorityScore),
    status: row.Status as KnowledgeGapDraftStatus,
    approvedKnowledgeItemId: row.ApprovedKnowledgeItemID
      ? normalizeUuid(row.ApprovedKnowledgeItemID)
      : null,
    reviewedByUserId: row.ReviewedByUserID
      ? normalizeUuid(row.ReviewedByUserID)
      : null,
    reviewedAtUtc: row.ReviewedAtUtc,
    createdAtUtc: row.CreatedAtUtc,
    updatedAtUtc: row.UpdatedAtUtc,
  };
}

export async function listKnowledgeGapDrafts(
  params: { businessId: string; status?: KnowledgeGapDraftStatus },
  deps: KnowledgeGapDbDeps = defaultDeps,
): Promise<KnowledgeGapDraft[]> {
  const result = await deps.query<GapDraftRow>(
    `SELECT TOP (200) ${DRAFT_COLUMNS}
     FROM dbo.TblKnowledgeGapDraft
     WHERE BusinessID = @businessId
       AND (@status IS NULL OR Status = @status)
     ORDER BY PriorityScore DESC, UpdatedAtUtc DESC`,
    [
      businessInput(params.businessId),
      {
        name: "status",
        type: sql.NVarChar(16),
        value: params.status ?? null,
      },
    ],
  );
  return result.recordset
    .map(mapDraft)
    .filter(
      (draft) =>
        normalizeUuid(draft.businessId) === normalizeUuid(params.businessId),
    );
}

export async function getKnowledgeGapDraft(
  params: { businessId: string; draftId: string },
  deps: KnowledgeGapDbDeps = defaultDeps,
): Promise<KnowledgeGapDraft | null> {
  const result = await deps.query<GapDraftRow>(
    `SELECT ${DRAFT_COLUMNS}
     FROM dbo.TblKnowledgeGapDraft
     WHERE BusinessID = @businessId AND DraftID = @draftId`,
    [
      businessInput(params.businessId),
      { name: "draftId", type: sql.UniqueIdentifier, value: params.draftId },
    ],
  );
  const row = result.recordset[0];
  if (!row) return null;
  const draft = mapDraft(row);
  // Identical draft id in another tenant is "not found" here.
  return normalizeUuid(draft.businessId) === normalizeUuid(params.businessId)
    && normalizeUuid(draft.id) === normalizeUuid(params.draftId)
    ? draft
    : null;
}

/**
 * Insert a proposal for a cluster, or refresh volume/priority of the
 * still-PENDING draft for it. APPROVED/REJECTED drafts are never
 * resurrected or mutated — the unique (BusinessID, ClusterKey) row is
 * the owner's decision record.
 */
export async function upsertKnowledgeGapDraft(
  params: { businessId: string; proposal: GapDraftProposal },
  deps: KnowledgeGapDbDeps = defaultDeps,
): Promise<void> {
  const proposal = params.proposal;
  await deps.query(
    `MERGE dbo.TblKnowledgeGapDraft AS target
     USING (SELECT @businessId AS BusinessID, @clusterKey AS ClusterKey) AS src
       ON target.BusinessID = src.BusinessID
      AND target.ClusterKey = src.ClusterKey
     WHEN MATCHED AND target.Status = N'PENDING' THEN
       UPDATE SET Volume = @volume,
                  PriorityScore = @priorityScore,
                  Cause = @cause,
                  UpdatedAtUtc = SYSUTCDATETIME()
     WHEN NOT MATCHED THEN
       INSERT (DraftID, BusinessID, ClusterKey, Title, Content, Category,
               AliasesJson, Cause, Volume, PriorityScore, Status)
       VALUES (@draftId, @businessId, @clusterKey, @title, @content,
               @category, @aliasesJson, @cause, @volume, @priorityScore,
               N'PENDING');`,
    [
      { name: "draftId", type: sql.UniqueIdentifier, value: randomUUID() },
      businessInput(params.businessId),
      { name: "clusterKey", type: sql.Char(64), value: proposal.clusterKey },
      { name: "title", type: sql.NVarChar(300), value: proposal.title },
      { name: "content", type: sql.NVarChar(sql.MAX), value: proposal.content },
      { name: "category", type: sql.NVarChar(32), value: proposal.category },
      {
        name: "aliasesJson",
        type: sql.NVarChar(sql.MAX),
        value: JSON.stringify(proposal.aliases),
      },
      { name: "cause", type: sql.NVarChar(32), value: proposal.cause },
      { name: "volume", type: sql.Int, value: proposal.volume },
      {
        name: "priorityScore",
        type: sql.Decimal(10, 2),
        value: proposal.priorityScore,
      },
    ],
  );
}

/** Mark a PENDING draft reviewed; returns false if it was already decided. */
export async function reviewKnowledgeGapDraft(
  params: {
    businessId: string;
    draftId: string;
    status: "APPROVED" | "REJECTED";
    approvedKnowledgeItemId?: string | null;
    reviewedByUserId: string;
  },
  deps: KnowledgeGapDbDeps = defaultDeps,
): Promise<boolean> {
  const result = await deps.query(
    `UPDATE dbo.TblKnowledgeGapDraft
     SET Status = @status,
         ApprovedKnowledgeItemID = @approvedKnowledgeItemId,
         ReviewedByUserID = @reviewedByUserId,
         ReviewedAtUtc = SYSUTCDATETIME(),
         UpdatedAtUtc = SYSUTCDATETIME()
     WHERE BusinessID = @businessId AND DraftID = @draftId
       AND Status = N'PENDING'`,
    [
      businessInput(params.businessId),
      { name: "draftId", type: sql.UniqueIdentifier, value: params.draftId },
      { name: "status", type: sql.NVarChar(16), value: params.status },
      {
        name: "approvedKnowledgeItemId",
        type: sql.UniqueIdentifier,
        value: params.approvedKnowledgeItemId ?? null,
      },
      {
        name: "reviewedByUserId",
        type: sql.UniqueIdentifier,
        value: params.reviewedByUserId,
      },
    ],
  );
  return (result.rowsAffected[0] ?? 0) > 0;
}
