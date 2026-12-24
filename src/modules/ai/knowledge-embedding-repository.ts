/**
 * Milestone 3 closure — persistence for knowledge embeddings
 * (TblKnowledgeEmbedding, migration 119, prepared not applied).
 *
 * Every read/write is tenant-filtered by BusinessID in SQL, on top of the
 * hybrid search layer's own tenant filter. Embeddings are derived data:
 * workspace deletion removes them, snapshots never export them, and the
 * sync below rebuilds them from knowledge content at any time.
 *
 * Sync policy (planReembedding): re-embed only items whose content hash
 * changed (or whose model changed); delete orphan rows whose item is gone,
 * inactive, or another tenant's. A stale vector for deleted content is the
 * worst kind of staleness, so orphans are removed in the same sync.
 */

import { query, sql, type QueryInput } from "@/lib/db";
import { normalizeUuid } from "@/lib/ids/uuid";

import type { EmbeddingProvider } from "./embedding-provider";
import {
  embedChangedKnowledge,
  type EmbeddedKnowledgeRecord,
  type KnowledgeSearchCandidate,
  type StoredEmbeddingRef,
} from "./hybrid-knowledge-search";

export interface StoredKnowledgeEmbedding extends StoredEmbeddingRef {
  businessId: string;
  dimensions: number;
  embedding: number[];
}

/** Injectable DB seam for tests; defaults to the shared pool. */
export interface EmbeddingDbDeps {
  query: <T = Record<string, unknown>>(
    text: string,
    inputs?: QueryInput[],
  ) => Promise<{ recordset: T[]; rowsAffected: number[] }>;
}

// Lazy wrapper: importing this module must not touch the DB layer
// (tests mock @/lib/db partially; retrieval fail-open handles the rest).
const defaultDeps: EmbeddingDbDeps = {
  query: (text, inputs) => query(text, inputs),
};

type EmbeddingRow = {
  BusinessID: string;
  KnowledgeItemID: string;
  EmbeddingModel: string;
  Dimensions: number;
  ContentHash: string;
  EmbeddingJson: string;
};

function parseEmbeddingJson(json: string, dimensions: number): number[] | null {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return null;
    const values = parsed.map((v) => (typeof v === "number" ? v : NaN));
    if (values.some((v) => !Number.isFinite(v))) return null;
    if (dimensions > 0 && values.length !== dimensions) return null;
    return values;
  } catch {
    return null;
  }
}

/** All stored embeddings for ONE tenant. Corrupt rows are skipped, never thrown. */
export async function listKnowledgeEmbeddings(
  businessId: string,
  deps: EmbeddingDbDeps = defaultDeps,
): Promise<StoredKnowledgeEmbedding[]> {
  const result = await deps.query<EmbeddingRow>(
    `SELECT BusinessID, KnowledgeItemID, EmbeddingModel, Dimensions,
            ContentHash, EmbeddingJson
     FROM dbo.TblKnowledgeEmbedding
     WHERE BusinessID = @businessId`,
    [{ name: "businessId", type: sql.UniqueIdentifier, value: businessId }],
  );
  const embeddings: StoredKnowledgeEmbedding[] = [];
  for (const row of result.recordset) {
    // Defense behind the SQL filter: a foreign tenant's vector (same
    // item id) is never returned for this tenant.
    if (normalizeUuid(row.BusinessID) !== normalizeUuid(businessId)) continue;
    const embedding = parseEmbeddingJson(row.EmbeddingJson, Number(row.Dimensions));
    if (!embedding) continue;
    embeddings.push({
      businessId: normalizeUuid(row.BusinessID),
      knowledgeItemId: normalizeUuid(row.KnowledgeItemID),
      contentHash: row.ContentHash.trim(),
      embeddingModel: row.EmbeddingModel,
      dimensions: Number(row.Dimensions),
      embedding,
    });
  }
  return embeddings;
}

export async function upsertKnowledgeEmbeddings(
  businessId: string,
  records: EmbeddedKnowledgeRecord[],
  deps: EmbeddingDbDeps = defaultDeps,
): Promise<number> {
  let written = 0;
  for (const record of records) {
    // Tenant guard: a record for another business is never written here.
    if (normalizeUuid(record.businessId) !== normalizeUuid(businessId)) continue;
    await deps.query(
      `MERGE dbo.TblKnowledgeEmbedding WITH (HOLDLOCK) AS target
       USING (SELECT @businessId AS BusinessID,
                     @knowledgeItemId AS KnowledgeItemID) AS src
         ON target.BusinessID = src.BusinessID
        AND target.KnowledgeItemID = src.KnowledgeItemID
       WHEN MATCHED THEN
         UPDATE SET
           EmbeddingModel = @embeddingModel,
           Dimensions = @dimensions,
           ContentHash = @contentHash,
           EmbeddingJson = @embeddingJson,
           UpdatedAtUtc = SYSUTCDATETIME()
       WHEN NOT MATCHED THEN
         INSERT (
           BusinessID, KnowledgeItemID, EmbeddingModel, Dimensions,
           ContentHash, EmbeddingJson, CreatedAtUtc, UpdatedAtUtc
         ) VALUES (
           @businessId, @knowledgeItemId, @embeddingModel, @dimensions,
           @contentHash, @embeddingJson, SYSUTCDATETIME(), SYSUTCDATETIME()
         );`,
      [
        { name: "businessId", type: sql.UniqueIdentifier, value: businessId },
        {
          name: "knowledgeItemId",
          type: sql.UniqueIdentifier,
          value: record.knowledgeItemId,
        },
        { name: "embeddingModel", type: sql.NVarChar(128), value: record.embeddingModel },
        { name: "dimensions", type: sql.Int, value: record.dimensions },
        { name: "contentHash", type: sql.Char(64), value: record.contentHash },
        {
          name: "embeddingJson",
          type: sql.NVarChar(sql.MAX),
          value: JSON.stringify(record.embedding),
        },
      ],
    );
    written += 1;
  }
  return written;
}

export async function deleteKnowledgeEmbeddings(
  businessId: string,
  knowledgeItemIds: string[],
  deps: EmbeddingDbDeps = defaultDeps,
): Promise<number> {
  let deleted = 0;
  for (const knowledgeItemId of knowledgeItemIds) {
    const result = await deps.query(
      `DELETE FROM dbo.TblKnowledgeEmbedding
       WHERE BusinessID = @businessId AND KnowledgeItemID = @knowledgeItemId`,
      [
        { name: "businessId", type: sql.UniqueIdentifier, value: businessId },
        {
          name: "knowledgeItemId",
          type: sql.UniqueIdentifier,
          value: knowledgeItemId,
        },
      ],
    );
    deleted += result.rowsAffected.reduce((sum, n) => sum + n, 0);
  }
  return deleted;
}

export interface KnowledgeEmbeddingSyncResult {
  embedded: number;
  unchanged: number;
  orphansDeleted: number;
}

/**
 * Bring stored embeddings in line with current knowledge for one tenant:
 * embed only new/changed items (content hash / model), delete orphans.
 * Callers treat failure as non-fatal (retrieval fails open to lexical).
 */
export async function syncKnowledgeEmbeddings(params: {
  businessId: string;
  items: KnowledgeSearchCandidate[];
  provider: EmbeddingProvider;
  deps?: EmbeddingDbDeps;
}): Promise<KnowledgeEmbeddingSyncResult> {
  const deps = params.deps ?? defaultDeps;
  const stored = await listKnowledgeEmbeddings(params.businessId, deps);
  const { records, unchangedIds, orphanIds } = await embedChangedKnowledge({
    businessId: params.businessId,
    items: params.items,
    stored,
    provider: params.provider,
  });
  const embedded = await upsertKnowledgeEmbeddings(
    params.businessId,
    records,
    deps,
  );
  const orphansDeleted = await deleteKnowledgeEmbeddings(
    params.businessId,
    orphanIds,
    deps,
  );
  return { embedded, unchanged: unchangedIds.length, orphansDeleted };
}
