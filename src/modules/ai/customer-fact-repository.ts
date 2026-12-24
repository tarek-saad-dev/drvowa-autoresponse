/**
 * Milestone 4 — persistence for per-customer facts (TblCustomerFact,
 * migration 120, prepared not applied) and the extraction watermark
 * (TblCustomerFactExtractionState).
 *
 * Every statement is tenant-filtered by BusinessID in SQL. Reads for the
 * reply path additionally require the contact to still have a
 * privacy-visible conversation, so a removed/reset contact's facts never
 * leak into a reply even before the purge worker hard-deletes them.
 * Writes apply a PlannedFactAction list in one transaction: insert the
 * new fact first (app-generated id), then close the superseded fact with
 * ValidToUtc + SupersededByID — invalidation, never silent deletion.
 * Hard deletes exist only for explicit privacy erasure / owner deletion.
 */

import { randomUUID } from "node:crypto";

import {
  query,
  sql,
  withTransaction,
  type QueryInput,
  type TransactionClient,
} from "@/lib/db";
import { normalizeUuid } from "@/lib/ids/uuid";

import {
  isCustomerFactType,
  type CustomerFact,
  type CustomerFactSource,
  type PlannedFactAction,
} from "./customer-facts";
import type { ConsolidationAction } from "./memory-consolidation";

/** Injectable DB seam for tests; defaults to the shared pool. */
export interface CustomerFactDbDeps {
  query: <T = Record<string, unknown>>(
    text: string,
    inputs?: QueryInput[],
  ) => Promise<{ recordset: T[]; rowsAffected: number[] }>;
  runTransaction?: typeof withTransaction;
}

// Lazy wrapper: importing this module must not touch the DB layer
// (tests mock @/lib/db partially; reply-path fail-open handles the rest).
const defaultDeps: CustomerFactDbDeps = {
  query: (text, inputs) => query(text, inputs),
};

type FactRow = {
  CustomerFactID: string;
  BusinessID: string;
  ContactID: string;
  FactType: string;
  FactValue: string;
  Source: string;
  SourceConversationID: string | null;
  Confidence: number;
  ValidFromUtc: Date;
  ValidToUtc: Date | null;
  SupersededByID: string | null;
  CreatedAtUtc: Date;
};

const FACT_COLUMNS = `CustomerFactID, BusinessID, ContactID, FactType,
  FactValue, Source, SourceConversationID, Confidence, ValidFromUtc,
  ValidToUtc, SupersededByID, CreatedAtUtc`;

function mapFact(row: FactRow): CustomerFact | null {
  if (!isCustomerFactType(row.FactType)) return null;
  const source: CustomerFactSource =
    row.Source === "OWNER_EDIT" || row.Source === "SYSTEM"
      ? row.Source
      : "CONVERSATION";
  return {
    id: normalizeUuid(row.CustomerFactID),
    businessId: normalizeUuid(row.BusinessID),
    contactId: normalizeUuid(row.ContactID),
    factType: row.FactType,
    value: row.FactValue,
    source,
    sourceConversationId: row.SourceConversationID
      ? normalizeUuid(row.SourceConversationID)
      : null,
    confidence: Number(row.Confidence),
    validFromUtc: row.ValidFromUtc,
    validToUtc: row.ValidToUtc,
    supersededById: row.SupersededByID
      ? normalizeUuid(row.SupersededByID)
      : null,
    createdAtUtc: row.CreatedAtUtc,
  };
}

/** Drop rows outside the requested scope (defense behind the SQL filter). */
function inScope(
  facts: CustomerFact[],
  businessId: string,
  contactId?: string,
): CustomerFact[] {
  return facts.filter(
    (fact) =>
      normalizeUuid(fact.businessId) === normalizeUuid(businessId)
      && (contactId === undefined
        || normalizeUuid(fact.contactId) === normalizeUuid(contactId)),
  );
}

function scopeInputs(businessId: string, contactId: string): QueryInput[] {
  return [
    { name: "businessId", type: sql.UniqueIdentifier, value: businessId },
    { name: "contactId", type: sql.UniqueIdentifier, value: contactId },
  ];
}

/** Active facts for one contact (reply injection + extraction planning). */
export async function listActiveCustomerFacts(
  params: { businessId: string; contactId: string },
  deps: CustomerFactDbDeps = defaultDeps,
): Promise<CustomerFact[]> {
  const result = await deps.query<FactRow>(
    `SELECT ${FACT_COLUMNS}
     FROM dbo.TblCustomerFact f
     WHERE f.BusinessID = @businessId AND f.ContactID = @contactId
       AND f.ValidToUtc IS NULL
       AND f.ValidFromUtc <= SYSUTCDATETIME()
       AND EXISTS (
         SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv
         JOIN dbo.TblConversation c
           ON c.BusinessID = pv.BusinessID
          AND c.ConversationID = pv.ConversationID
         WHERE pv.BusinessID = f.BusinessID AND c.ContactID = f.ContactID
       )
     ORDER BY f.ValidFromUtc DESC`,
    scopeInputs(params.businessId, params.contactId),
  );
  return inScope(
    result.recordset
      .map(mapFact)
      .filter((fact): fact is CustomerFact => fact !== null),
    params.businessId,
    params.contactId,
  );
}

/** All facts incl. invalidated history (owner dashboard / audit). */
export async function listCustomerFacts(
  params: { businessId: string; contactId: string; includeHistory: boolean },
  deps: CustomerFactDbDeps = defaultDeps,
): Promise<CustomerFact[]> {
  const result = await deps.query<FactRow>(
    `SELECT TOP (200) ${FACT_COLUMNS}
     FROM dbo.TblCustomerFact
     WHERE BusinessID = @businessId AND ContactID = @contactId
       ${params.includeHistory ? "" : "AND ValidToUtc IS NULL"}
     ORDER BY CreatedAtUtc DESC`,
    scopeInputs(params.businessId, params.contactId),
  );
  return inScope(
    result.recordset
      .map(mapFact)
      .filter((fact): fact is CustomerFact => fact !== null),
    params.businessId,
    params.contactId,
  );
}

/** Facts for every WhatsApp contact linked to one CRM customer. */
export async function listCustomerFactsForCrmCustomer(
  params: { businessId: string; customerId: string; includeHistory: boolean },
  deps: CustomerFactDbDeps = defaultDeps,
): Promise<CustomerFact[]> {
  const result = await deps.query<FactRow>(
    `SELECT TOP (200) f.CustomerFactID, f.BusinessID, f.ContactID, f.FactType,
            f.FactValue, f.Source, f.SourceConversationID, f.Confidence,
            f.ValidFromUtc, f.ValidToUtc, f.SupersededByID, f.CreatedAtUtc
     FROM dbo.TblCustomerFact f
     JOIN dbo.TblCrmContactLink link
       ON link.BusinessID = f.BusinessID AND link.ContactID = f.ContactID
     JOIN dbo.TblCrmCustomer cust
       ON cust.BusinessID = link.BusinessID AND cust.CustomerID = link.CustomerID
     WHERE f.BusinessID = @businessId AND link.CustomerID = @customerId
       ${params.includeHistory ? "" : "AND f.ValidToUtc IS NULL"}
     ORDER BY f.CreatedAtUtc DESC`,
    [
      { name: "businessId", type: sql.UniqueIdentifier, value: params.businessId },
      { name: "customerId", type: sql.UniqueIdentifier, value: params.customerId },
    ],
  );
  return inScope(
    result.recordset
      .map(mapFact)
      .filter((fact): fact is CustomerFact => fact !== null),
    params.businessId,
  );
}

/** Contact ids linked to a CRM customer of this tenant (ownership check). */
export async function listContactIdsForCrmCustomer(
  params: { businessId: string; customerId: string },
  deps: CustomerFactDbDeps = defaultDeps,
): Promise<string[]> {
  const result = await deps.query<{ ContactID: string }>(
    `SELECT link.ContactID
     FROM dbo.TblCrmContactLink link
     JOIN dbo.TblCrmCustomer cust
       ON cust.BusinessID = link.BusinessID AND cust.CustomerID = link.CustomerID
     WHERE link.BusinessID = @businessId AND link.CustomerID = @customerId`,
    [
      { name: "businessId", type: sql.UniqueIdentifier, value: params.businessId },
      { name: "customerId", type: sql.UniqueIdentifier, value: params.customerId },
    ],
  );
  return result.recordset.map((row) => normalizeUuid(row.ContactID));
}

export type ApplyFactPlanResult = {
  insertedIds: string[];
  supersededIds: string[];
  invalidatedIds: string[];
};

/**
 * Apply planned actions atomically. Insert-then-close ordering keeps the
 * SupersededByID FK valid at every step; closing is guarded on
 * ValidToUtc IS NULL so a concurrent extraction cannot double-close or
 * resurrect a fact (the losing close simply affects zero rows).
 */
export async function applyCustomerFactPlan(
  params: {
    businessId: string;
    contactId: string;
    source: CustomerFactSource;
    sourceConversationId: string | null;
    actions: PlannedFactAction[];
    now?: Date;
  },
  deps: CustomerFactDbDeps = defaultDeps,
): Promise<ApplyFactPlanResult> {
  const result: ApplyFactPlanResult = {
    insertedIds: [],
    supersededIds: [],
    invalidatedIds: [],
  };
  const writes = params.actions.filter((action) => action.kind !== "noop");
  if (writes.length === 0) return result;
  const now = params.now ?? new Date();
  const runTransaction = deps.runTransaction ?? withTransaction;

  await runTransaction(async (trx: TransactionClient) => {
    for (const action of writes) {
      if (action.kind === "insert" || action.kind === "supersede") {
        const newId = randomUUID();
        await trx.execute(
          `INSERT INTO dbo.TblCustomerFact (
             CustomerFactID, BusinessID, ContactID, FactType, FactValue,
             Source, SourceConversationID, Confidence, ValidFromUtc,
             ValidToUtc, SupersededByID, CreatedAtUtc
           ) VALUES (
             @factId, @businessId, @contactId, @factType, @factValue,
             @source, @sourceConversationId, @confidence, @now,
             NULL, NULL, @now
           )`,
          [
            { name: "factId", type: sql.UniqueIdentifier, value: newId },
            ...scopeInputs(params.businessId, params.contactId),
            { name: "factType", type: sql.NVarChar(32), value: action.factType },
            { name: "factValue", type: sql.NVarChar(500), value: action.value },
            { name: "source", type: sql.NVarChar(16), value: params.source },
            {
              name: "sourceConversationId",
              type: sql.UniqueIdentifier,
              value: params.sourceConversationId,
            },
            { name: "confidence", type: sql.Decimal(4, 3), value: action.confidence },
            { name: "now", type: sql.DateTime2, value: now },
          ],
        );
        result.insertedIds.push(newId);
        if (action.kind === "supersede") {
          const closed = await trx.execute(
            `UPDATE dbo.TblCustomerFact
             SET ValidToUtc = @now, SupersededByID = @newFactId
             WHERE BusinessID = @businessId AND ContactID = @contactId
               AND CustomerFactID = @oldFactId AND ValidToUtc IS NULL`,
            [
              ...scopeInputs(params.businessId, params.contactId),
              { name: "oldFactId", type: sql.UniqueIdentifier, value: action.oldFactId },
              { name: "newFactId", type: sql.UniqueIdentifier, value: newId },
              { name: "now", type: sql.DateTime2, value: now },
            ],
          );
          if (closed > 0) result.supersededIds.push(action.oldFactId);
        }
      } else if (action.kind === "invalidate") {
        const closed = await trx.execute(
          `UPDATE dbo.TblCustomerFact
           SET ValidToUtc = @now
           WHERE BusinessID = @businessId AND ContactID = @contactId
             AND CustomerFactID = @factId AND ValidToUtc IS NULL`,
          [
            ...scopeInputs(params.businessId, params.contactId),
            { name: "factId", type: sql.UniqueIdentifier, value: action.factId },
            { name: "now", type: sql.DateTime2, value: now },
          ],
        );
        if (closed > 0) result.invalidatedIds.push(action.factId);
      }
    }
  });
  return result;
}

/**
 * Owner hard-delete of one fact (explicit erasure of that row). History
 * rows pointing at it keep their validity window; only the link is nulled
 * so the self-FK cannot block the delete. Tenant + contact scoped.
 */
export async function hardDeleteCustomerFact(
  params: { businessId: string; contactId: string; factId: string },
  deps: CustomerFactDbDeps = defaultDeps,
): Promise<boolean> {
  const runTransaction = deps.runTransaction ?? withTransaction;
  let deleted = 0;
  await runTransaction(async (trx: TransactionClient) => {
    await trx.execute(
      `UPDATE dbo.TblCustomerFact SET SupersededByID = NULL
       WHERE BusinessID = @businessId AND SupersededByID = @factId`,
      [
        { name: "businessId", type: sql.UniqueIdentifier, value: params.businessId },
        { name: "factId", type: sql.UniqueIdentifier, value: params.factId },
      ],
    );
    deleted = await trx.execute(
      `DELETE FROM dbo.TblCustomerFact
       WHERE BusinessID = @businessId AND ContactID = @contactId
         AND CustomerFactID = @factId`,
      [
        ...scopeInputs(params.businessId, params.contactId),
        { name: "factId", type: sql.UniqueIdentifier, value: params.factId },
      ],
    );
  });
  return deleted > 0;
}

export type ForgetCustomerMemoryResult = {
  factsDeleted: number;
  extractionStatesDeleted: number;
  conversationMemoriesDeleted: number;
  gapEventsDeleted: number;
};

/**
 * Explicit privacy erasure for one contact ("forget this customer"):
 * hard-deletes every fact (active and history), the extraction watermark,
 * the M1 conversation summaries of the contact's conversations, and the
 * M5 knowledge-gap events derived from those conversations (normalized
 * questions are still customer-derived data).
 * Knowledge embeddings are per knowledge item, never per customer, so
 * there is no customer-linked embedding to delete. Guarded with
 * OBJECT_ID so erasure still runs before migration 120/117 land.
 */
export async function forgetCustomerMemory(
  params: { businessId: string; contactId: string },
  deps: CustomerFactDbDeps = defaultDeps,
): Promise<ForgetCustomerMemoryResult> {
  const runTransaction = deps.runTransaction ?? withTransaction;
  const result: ForgetCustomerMemoryResult = {
    factsDeleted: 0,
    extractionStatesDeleted: 0,
    conversationMemoriesDeleted: 0,
    gapEventsDeleted: 0,
  };
  await runTransaction(async (trx: TransactionClient) => {
    const inputs = scopeInputs(params.businessId, params.contactId);
    const countRows = async (
      table: string,
      where: string,
    ): Promise<number> => {
      const counted = await trx.query<{ Total: number }>(
        `IF OBJECT_ID(N'dbo.${table}', N'U') IS NULL
           SELECT 0 AS Total;
         ELSE
           SELECT COUNT(1) AS Total FROM dbo.${table} WHERE ${where}`,
        inputs,
      );
      return Number(counted.recordset[0]?.Total ?? 0);
    };

    result.factsDeleted = await countRows(
      "TblCustomerFact",
      "BusinessID = @businessId AND ContactID = @contactId",
    );
    result.extractionStatesDeleted = await countRows(
      "TblCustomerFactExtractionState",
      "BusinessID = @businessId AND ContactID = @contactId",
    );
    result.conversationMemoriesDeleted = await countRows(
      "TblConversationMemory",
      `BusinessID = @businessId AND ConversationID IN (
         SELECT ConversationID FROM dbo.TblConversation
         WHERE BusinessID = @businessId AND ContactID = @contactId
       )`,
    );
    result.gapEventsDeleted = await countRows(
      "TblKnowledgeGapEvent",
      `BusinessID = @businessId AND ConversationID IN (
         SELECT ConversationID FROM dbo.TblConversation
         WHERE BusinessID = @businessId AND ContactID = @contactId
       )`,
    );

    await trx.execute(
      `IF OBJECT_ID(N'dbo.TblCustomerFact', N'U') IS NOT NULL
       BEGIN
         UPDATE dbo.TblCustomerFact SET SupersededByID = NULL
         WHERE BusinessID = @businessId AND ContactID = @contactId;
         DELETE FROM dbo.TblCustomerFact
         WHERE BusinessID = @businessId AND ContactID = @contactId;
       END;
       IF OBJECT_ID(N'dbo.TblCustomerFactExtractionState', N'U') IS NOT NULL
         DELETE FROM dbo.TblCustomerFactExtractionState
         WHERE BusinessID = @businessId AND ContactID = @contactId;
       IF OBJECT_ID(N'dbo.TblConversationMemory', N'U') IS NOT NULL
         DELETE FROM dbo.TblConversationMemory
         WHERE BusinessID = @businessId AND ConversationID IN (
           SELECT ConversationID FROM dbo.TblConversation
           WHERE BusinessID = @businessId AND ContactID = @contactId
         );
       IF OBJECT_ID(N'dbo.TblKnowledgeGapEvent', N'U') IS NOT NULL
         DELETE FROM dbo.TblKnowledgeGapEvent
         WHERE BusinessID = @businessId AND ConversationID IN (
           SELECT ConversationID FROM dbo.TblConversation
           WHERE BusinessID = @businessId AND ContactID = @contactId
         );`,
      inputs,
    );
  });
  return result;
}

// ---------------------------------------------------------------------------
// Extraction watermark
// ---------------------------------------------------------------------------

export async function getExtractionWatermark(
  params: { businessId: string; conversationId: string },
  deps: CustomerFactDbDeps = defaultDeps,
): Promise<number> {
  const result = await deps.query<{ ExtractedMessageCount: number }>(
    `SELECT ExtractedMessageCount
     FROM dbo.TblCustomerFactExtractionState
     WHERE BusinessID = @businessId AND ConversationID = @conversationId`,
    [
      { name: "businessId", type: sql.UniqueIdentifier, value: params.businessId },
      {
        name: "conversationId",
        type: sql.UniqueIdentifier,
        value: params.conversationId,
      },
    ],
  );
  return Number(result.recordset[0]?.ExtractedMessageCount ?? 0);
}

export async function setExtractionWatermark(
  params: {
    businessId: string;
    contactId: string;
    conversationId: string;
    extractedMessageCount: number;
  },
  deps: CustomerFactDbDeps = defaultDeps,
): Promise<void> {
  // Monotonic: a stale/concurrent extraction never moves the mark back.
  await deps.query(
    `MERGE dbo.TblCustomerFactExtractionState WITH (HOLDLOCK) AS target
     USING (SELECT @businessId AS BusinessID, @conversationId AS ConversationID) AS src
       ON target.BusinessID = src.BusinessID
      AND target.ConversationID = src.ConversationID
     WHEN MATCHED AND @extractedMessageCount >= target.ExtractedMessageCount THEN
       UPDATE SET
         ContactID = @contactId,
         ExtractedMessageCount = @extractedMessageCount,
         LastExtractedAtUtc = SYSUTCDATETIME(),
         UpdatedAtUtc = SYSUTCDATETIME()
     WHEN NOT MATCHED THEN
       INSERT (
         BusinessID, ContactID, ConversationID, ExtractedMessageCount,
         LastExtractedAtUtc, CreatedAtUtc, UpdatedAtUtc
       ) VALUES (
         @businessId, @contactId, @conversationId, @extractedMessageCount,
         SYSUTCDATETIME(), SYSUTCDATETIME(), SYSUTCDATETIME()
       );`,
    [
      { name: "businessId", type: sql.UniqueIdentifier, value: params.businessId },
      { name: "contactId", type: sql.UniqueIdentifier, value: params.contactId },
      {
        name: "conversationId",
        type: sql.UniqueIdentifier,
        value: params.conversationId,
      },
      {
        name: "extractedMessageCount",
        type: sql.Int,
        value: Math.max(0, params.extractedMessageCount),
      },
    ],
  );
}

// ---------------------------------------------------------------------------
// Owner report + temporal (as-of) reads (M5/M6)
// ---------------------------------------------------------------------------

/** Recent complaint-resolution facts across the tenant (owner report). */
export async function listRecentComplaintFacts(
  params: { businessId: string; sinceUtc: Date; limit?: number },
  deps: CustomerFactDbDeps = defaultDeps,
): Promise<CustomerFact[]> {
  const limit = Math.min(100, Math.max(1, params.limit ?? 20));
  const result = await deps.query<FactRow>(
    `SELECT TOP (${limit}) ${FACT_COLUMNS}
     FROM dbo.TblCustomerFact
     WHERE BusinessID = @businessId
       AND FactType = N'COMPLAINT_RESOLUTION'
       AND ValidToUtc IS NULL
       AND ValidFromUtc >= @sinceUtc
     ORDER BY ValidFromUtc DESC`,
    [
      { name: "businessId", type: sql.UniqueIdentifier, value: params.businessId },
      { name: "sinceUtc", type: sql.DateTime2, value: params.sinceUtc },
    ],
  );
  return inScope(
    result.recordset
      .map(mapFact)
      .filter((fact): fact is CustomerFact => fact !== null),
    params.businessId,
  );
}

/** Active fact count for the tenant (owner report memory numbers). */
export async function countActiveCustomerFacts(
  params: { businessId: string },
  deps: CustomerFactDbDeps = defaultDeps,
): Promise<number> {
  const result = await deps.query<{ Total: number }>(
    `SELECT COUNT(*) AS Total
     FROM dbo.TblCustomerFact
     WHERE BusinessID = @businessId AND ValidToUtc IS NULL`,
    [{ name: "businessId", type: sql.UniqueIdentifier, value: params.businessId }],
  );
  return Number(result.recordset[0]?.Total ?? 0);
}

/**
 * Facts that were true at a past instant for one contact (M6 temporal
 * query over the M4 invalidation history — the cheap Zep/Graphiti
 * lesson: validity windows answer "what was true on date X" without a
 * graph database). Bounds mirror isFactActiveAt: validFrom <= at < validTo.
 */
export async function listCustomerFactsAsOf(
  params: { businessId: string; contactId: string; atUtc: Date },
  deps: CustomerFactDbDeps = defaultDeps,
): Promise<CustomerFact[]> {
  const result = await deps.query<FactRow>(
    `SELECT TOP (200) ${FACT_COLUMNS}
     FROM dbo.TblCustomerFact
     WHERE BusinessID = @businessId AND ContactID = @contactId
       AND ValidFromUtc <= @atUtc
       AND (ValidToUtc IS NULL OR ValidToUtc > @atUtc)
     ORDER BY ValidFromUtc DESC`,
    [
      ...scopeInputs(params.businessId, params.contactId),
      { name: "atUtc", type: sql.DateTime2, value: params.atUtc },
    ],
  );
  return inScope(
    result.recordset
      .map(mapFact)
      .filter((fact): fact is CustomerFact => fact !== null),
    params.businessId,
    params.contactId,
  );
}

// ---------------------------------------------------------------------------
// Nightly consolidation persistence (memory-consolidation.ts plans, this
// applies). No new table/migration: consolidation only closes open rows
// (ValidToUtc + SupersededByID), the same invalidation shape extraction
// already writes, so it works on the existing migration-120 schema and is
// fail-open before it (the nightly runner reports the section unavailable).
// ---------------------------------------------------------------------------


/**
 * Raw mapper for consolidation: unlike mapFact it does NOT drop corrupt
 * rows (unknown type, null value, NaN confidence, unparseable dates) —
 * finding and closing exactly those rows is consolidation's job. The
 * planner re-validates everything; casts here are deliberate.
 */
function mapFactRaw(row: FactRow): CustomerFact {
  const asDate = (value: unknown): Date =>
    value instanceof Date ? value : new Date(value as string);
  return {
    id: normalizeUuid(row.CustomerFactID),
    businessId: normalizeUuid(row.BusinessID),
    contactId: normalizeUuid(row.ContactID),
    factType: row.FactType as CustomerFact["factType"],
    value: row.FactValue as string,
    source:
      row.Source === "OWNER_EDIT" || row.Source === "SYSTEM"
        ? row.Source
        : "CONVERSATION",
    sourceConversationId: row.SourceConversationID
      ? normalizeUuid(row.SourceConversationID)
      : null,
    confidence: Number(row.Confidence),
    validFromUtc: asDate(row.ValidFromUtc),
    validToUtc: row.ValidToUtc === null ? null : asDate(row.ValidToUtc),
    supersededById: row.SupersededByID
      ? normalizeUuid(row.SupersededByID)
      : null,
    createdAtUtc: asDate(row.CreatedAtUtc),
  };
}

/** Hard cap per nightly pass; the next night continues where this stopped. */
export const MAX_CONSOLIDATION_FACTS_PER_RUN = 5_000;

/**
 * Open facts for one tenant, oldest first, bounded. Ordered by contact so
 * a capped run still consolidates whole contacts rather than half of many.
 */
export async function listOpenFactsForConsolidation(
  params: { businessId: string; limit?: number },
  deps: CustomerFactDbDeps = defaultDeps,
): Promise<CustomerFact[]> {
  const limit = Math.min(
    MAX_CONSOLIDATION_FACTS_PER_RUN,
    Math.max(1, params.limit ?? MAX_CONSOLIDATION_FACTS_PER_RUN),
  );
  const result = await deps.query<FactRow>(
    `SELECT TOP (${limit}) ${FACT_COLUMNS}
     FROM dbo.TblCustomerFact
     WHERE BusinessID = @businessId AND ValidToUtc IS NULL
     ORDER BY ContactID, FactType, ValidFromUtc`,
    [{ name: "businessId", type: sql.UniqueIdentifier, value: params.businessId }],
  );
  return result.recordset.map(mapFactRaw);
}

/** Tenants that currently hold open facts (nightly runner discovery). */
export async function listBusinessIdsWithOpenFacts(
  deps: CustomerFactDbDeps = defaultDeps,
): Promise<string[]> {
  const result = await deps.query<{ BusinessID: string }>(
    `SELECT DISTINCT BusinessID
     FROM dbo.TblCustomerFact
     WHERE ValidToUtc IS NULL`,
  );
  return result.recordset.map((row) => normalizeUuid(row.BusinessID));
}

export type ApplyConsolidationResult = {
  /** Rows this call actually closed (guard matched). */
  closedIds: string[];
  /** Planned rows already closed by a concurrent run/extraction. */
  alreadyClosedIds: string[];
};

/**
 * Apply one contact's consolidation actions in one transaction. Every
 * close is guarded on ValidToUtc IS NULL: a concurrent extraction,
 * owner edit, or overlapping nightly run that already closed the row
 * turns this close into a zero-row no-op instead of a double-close or a
 * winner flip. That guard is the restart/overlap idempotency mechanism —
 * re-applying the same plan after a crash closes only what remains.
 */
export async function applyConsolidationActions(
  params: {
    businessId: string;
    contactId: string;
    actions: ConsolidationAction[];
  },
  deps: CustomerFactDbDeps = defaultDeps,
): Promise<ApplyConsolidationResult> {
  const result: ApplyConsolidationResult = {
    closedIds: [],
    alreadyClosedIds: [],
  };
  const actions = params.actions.filter(
    (action) => action.contactId === params.contactId && action.factId,
  );
  if (actions.length === 0) return result;
  const runTransaction = deps.runTransaction ?? withTransaction;
  await runTransaction(async (trx: TransactionClient) => {
    for (const action of actions) {
      const closed = await trx.execute(
        `UPDATE dbo.TblCustomerFact
         SET ValidToUtc = @validToUtc, SupersededByID = @supersededById
         WHERE BusinessID = @businessId AND ContactID = @contactId
           AND CustomerFactID = @factId AND ValidToUtc IS NULL`,
        [
          ...scopeInputs(params.businessId, params.contactId),
          { name: "factId", type: sql.UniqueIdentifier, value: action.factId },
          {
            name: "validToUtc",
            type: sql.DateTime2,
            value: action.validToUtc,
          },
          {
            name: "supersededById",
            type: sql.UniqueIdentifier,
            value: action.supersededById,
          },
        ],
      );
      if (closed > 0) result.closedIds.push(action.factId);
      else result.alreadyClosedIds.push(action.factId);
    }
  });
  return result;
}

/**
 * Fact closures since an instant (owner-report weekly reflection).
 * Superseded = closed with a winner link (duplicate/contradiction merge);
 * the remainder is expiry/corruption/forget. Extraction supersedes count
 * here too — the report labels the total honestly as closures, since no
 * column distinguishes the closer and adding one needs a migration.
 */
export async function countFactClosuresSince(
  params: { businessId: string; sinceUtc: Date },
  deps: CustomerFactDbDeps = defaultDeps,
): Promise<{ closed: number; superseded: number }> {
  const result = await deps.query<{ Closed: number; Superseded: number }>(
    `SELECT COUNT(*) AS Closed,
            SUM(CASE WHEN SupersededByID IS NOT NULL THEN 1 ELSE 0 END)
              AS Superseded
     FROM dbo.TblCustomerFact
     WHERE BusinessID = @businessId
       AND ValidToUtc IS NOT NULL AND ValidToUtc >= @sinceUtc`,
    [
      { name: "businessId", type: sql.UniqueIdentifier, value: params.businessId },
      { name: "sinceUtc", type: sql.DateTime2, value: params.sinceUtc },
    ],
  );
  return {
    closed: Number(result.recordset[0]?.Closed ?? 0),
    superseded: Number(result.recordset[0]?.Superseded ?? 0),
  };
}
