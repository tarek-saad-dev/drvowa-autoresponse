/**
 * Milestone 1 — persistence for the rolling conversation summary + slots.
 * One row per (business, conversation); absence means no memory yet.
 *
 * Privacy: reads join VwPrivacyVisibleConversation so a removed/blocked/
 * reset conversation never leaks its summary into a reply, and the
 * summarization source is restricted to VwPrivacyAiEligibleMessage (the
 * same eligibility view the AI privacy layer defines). Purge/reset paths
 * delete these rows (see privacy-purge-service / workspace-reset-service).
 */

import { query, sql, type TransactionClient } from "@/lib/db";
import { normalizeUuid } from "@/lib/ids/uuid";

import {
  parseSlotsJson,
  serializeSlots,
  type ConversationSlots,
  type MemoryMessage,
} from "./conversation-memory";

export type StoredConversationMemory = {
  businessId: string;
  conversationId: string;
  summaryText: string;
  summarizedMessageCount: number;
  slots: ConversationSlots;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

type MemoryRow = {
  BusinessID: string;
  ConversationID: string;
  SummaryText: string;
  SummarizedMessageCount: number;
  SlotsJson: string;
  CreatedAtUtc: Date;
  UpdatedAtUtc: Date;
};

function db(trx?: TransactionClient) {
  return {
    query: trx ? trx.query.bind(trx) : query,
    execute: trx
      ? trx.execute.bind(trx)
      : async (text: string, inputs: Parameters<typeof query>[1] = []) => {
          const result = await query(text, inputs);
          return result.rowsAffected.reduce((s, n) => s + n, 0);
        },
  };
}

function scopeInputs(params: { businessId: string; conversationId: string }) {
  return [
    { name: "businessId", type: sql.UniqueIdentifier, value: params.businessId },
    {
      name: "conversationId",
      type: sql.UniqueIdentifier,
      value: params.conversationId,
    },
  ];
}

export async function getConversationMemory(
  params: { businessId: string; conversationId: string },
  trx?: TransactionClient,
): Promise<StoredConversationMemory | null> {
  const result = await db(trx).query<MemoryRow>(
    `SELECT m.BusinessID, m.ConversationID, m.SummaryText,
            m.SummarizedMessageCount, m.SlotsJson, m.CreatedAtUtc, m.UpdatedAtUtc
     FROM dbo.TblConversationMemory m
     WHERE m.BusinessID = @businessId AND m.ConversationID = @conversationId
       AND EXISTS (
         SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv
         WHERE pv.BusinessID = m.BusinessID
           AND pv.ConversationID = m.ConversationID
       )`,
    scopeInputs(params),
  );
  const row = result.recordset[0];
  if (!row) return null;
  // Defense behind the SQL filter: identical conversation id in another
  // tenant never surfaces as this tenant's summary.
  if (
    normalizeUuid(row.BusinessID) !== normalizeUuid(params.businessId)
    || normalizeUuid(row.ConversationID) !== normalizeUuid(params.conversationId)
  ) {
    return null;
  }
  return {
    businessId: normalizeUuid(row.BusinessID),
    conversationId: normalizeUuid(row.ConversationID),
    summaryText: row.SummaryText,
    summarizedMessageCount: Number(row.SummarizedMessageCount),
    slots: parseSlotsJson(row.SlotsJson),
    createdAtUtc: row.CreatedAtUtc,
    updatedAtUtc: row.UpdatedAtUtc,
  };
}

export async function upsertConversationMemory(
  params: {
    businessId: string;
    conversationId: string;
    summaryText: string;
    summarizedMessageCount: number;
    slots: ConversationSlots;
  },
  trx?: TransactionClient,
): Promise<void> {
  // Monotonic guard: a concurrent/stale refresh must never move the
  // summarized count (or the summary built from it) backwards.
  await db(trx).execute(
    `MERGE dbo.TblConversationMemory WITH (HOLDLOCK) AS target
     USING (SELECT @businessId AS BusinessID, @conversationId AS ConversationID) AS src
       ON target.BusinessID = src.BusinessID
      AND target.ConversationID = src.ConversationID
     WHEN MATCHED AND @summarizedMessageCount >= target.SummarizedMessageCount THEN
       UPDATE SET
         SummaryText = @summaryText,
         SummarizedMessageCount = @summarizedMessageCount,
         SlotsJson = @slotsJson,
         UpdatedAtUtc = SYSUTCDATETIME()
     WHEN NOT MATCHED THEN
       INSERT (
         BusinessID, ConversationID, SummaryText, SummarizedMessageCount,
         SlotsJson, CreatedAtUtc, UpdatedAtUtc
       ) VALUES (
         @businessId, @conversationId, @summaryText, @summarizedMessageCount,
         @slotsJson, SYSUTCDATETIME(), SYSUTCDATETIME()
       );`,
    [
      ...scopeInputs(params),
      { name: "summaryText", type: sql.NVarChar(1200), value: params.summaryText },
      {
        name: "summarizedMessageCount",
        type: sql.Int,
        value: params.summarizedMessageCount,
      },
      {
        name: "slotsJson",
        type: sql.NVarChar(1000),
        value: serializeSlots(params.slots),
      },
    ],
  );
}

export async function deleteConversationMemory(
  params: { businessId: string; conversationId: string },
  trx?: TransactionClient,
): Promise<void> {
  await db(trx).execute(
    `DELETE FROM dbo.TblConversationMemory
     WHERE BusinessID = @businessId AND ConversationID = @conversationId`,
    scopeInputs(params),
  );
}

/**
 * Count/list of AI-eligible text messages in timeline order. Offsets are
 * oldest-first and stable under appends (new messages land at the end);
 * a privacy purge deletes the memory row, so offsets never silently shift
 * under a live summary.
 */
const ELIGIBLE_TEXT_WHERE = `
  m.BusinessID = @businessId
  AND m.ConversationID = @conversationId
  AND m.ContentType = N'TEXT'
  AND m.TextContent IS NOT NULL
  AND LEN(LTRIM(RTRIM(m.TextContent))) > 0
  AND EXISTS (
    SELECT 1 FROM dbo.VwPrivacyAiEligibleMessage e
    WHERE e.BusinessID = m.BusinessID AND e.MessageID = m.MessageID
  )`;

export async function countEligibleTextMessages(
  params: { businessId: string; conversationId: string },
  trx?: TransactionClient,
): Promise<number> {
  const result = await db(trx).query<{ Total: number }>(
    `SELECT COUNT(1) AS Total FROM dbo.TblMessage m WHERE ${ELIGIBLE_TEXT_WHERE}`,
    scopeInputs(params),
  );
  return Number(result.recordset[0]?.Total ?? 0);
}

export async function listEligibleTextMessagesRange(
  params: {
    businessId: string;
    conversationId: string;
    offset: number;
    limit: number;
  },
  trx?: TransactionClient,
): Promise<MemoryMessage[]> {
  const result = await db(trx).query<{
    Direction: string;
    TextContent: string | null;
  }>(
    `SELECT m.Direction, m.TextContent
     FROM dbo.TblMessage m
     WHERE ${ELIGIBLE_TEXT_WHERE}
     ORDER BY ISNULL(m.ProviderTimestampUtc, m.CreatedAtUtc) ASC,
              m.CreatedAtUtc ASC, m.MessageID ASC
     OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
    [
      ...scopeInputs(params),
      { name: "offset", type: sql.Int, value: Math.max(0, params.offset) },
      { name: "limit", type: sql.Int, value: Math.max(1, params.limit) },
    ],
  );
  return result.recordset.map((row) => ({
    direction: row.Direction === "INBOUND" ? "INBOUND" : "OUTBOUND",
    textContent: row.TextContent,
  }));
}
