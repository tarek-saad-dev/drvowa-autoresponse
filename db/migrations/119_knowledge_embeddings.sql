-- Milestone 3 closure: persistent knowledge embeddings for hybrid search.
-- One row per (business, knowledge item): the embedding of the item's
-- search-normalized text (topic + title + content), the content hash it was
-- computed from (re-embed only when the hash changes), and the model +
-- dimensions so a model switch is detected and re-embedded.
-- EmbeddingJson is a JSON array of floats (portable across SQL Server
-- versions; cosine is computed in the app over one tenant's small KB).
-- Derived data: rows are deleted with their workspace/item and are never
-- exported in workspace snapshots; they can always be rebuilt by re-embedding.
-- Prepared only — NOT applied by this change. Apply with the normal
-- migration gate + verified backup, like every other migration.
--
-- Rollback / recovery (manual, only with explicit approval + verified backup):
--   1. Deploy the previous app build first (it ignores this table;
--      hybrid search fails open to lexical retrieval without embeddings).
--   2. DROP TABLE dbo.TblKnowledgeEmbedding;
--   3. DELETE FROM dbo.TblSchemaMigration WHERE Version = N'119';
IF OBJECT_ID(N'dbo.TblKnowledgeEmbedding', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblKnowledgeEmbedding (
    BusinessID UNIQUEIDENTIFIER NOT NULL,
    KnowledgeItemID UNIQUEIDENTIFIER NOT NULL,
    EmbeddingModel NVARCHAR(128) NOT NULL,
    Dimensions INT NOT NULL,
    ContentHash CHAR(64) NOT NULL,
    EmbeddingJson NVARCHAR(MAX) NOT NULL,
    CreatedAtUtc DATETIME2 NOT NULL
      CONSTRAINT DF_TblKnowledgeEmbedding_CreatedAtUtc DEFAULT SYSUTCDATETIME(),
    UpdatedAtUtc DATETIME2 NOT NULL
      CONSTRAINT DF_TblKnowledgeEmbedding_UpdatedAtUtc DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_TblKnowledgeEmbedding
      PRIMARY KEY (BusinessID, KnowledgeItemID),
    CONSTRAINT CK_TblKnowledgeEmbedding_Dimensions CHECK (Dimensions > 0),
    CONSTRAINT CK_TblKnowledgeEmbedding_Json CHECK (ISJSON(EmbeddingJson) = 1),
    CONSTRAINT FK_TblKnowledgeEmbedding_Business FOREIGN KEY (BusinessID)
      REFERENCES dbo.TblBusiness (BusinessID) ON DELETE NO ACTION,
    CONSTRAINT FK_TblKnowledgeEmbedding_Item FOREIGN KEY (KnowledgeItemID)
      REFERENCES dbo.TblKnowledgeItem (KnowledgeItemID) ON DELETE NO ACTION
  );
END;
GO
