-- Milestone 2: structured knowledge validity, versioning and aliases.
-- Additive and backward-compatible: existing rows default to Status='ACTIVE',
-- Version=1, no validity window (NULL = unbounded), no aliases.
-- Expiry is derived from ValidToUtc at retrieval time; rows are never
-- deleted or silently mutated when they expire, so history is preserved.
--
-- Rollback / recovery (manual, only with explicit approval + verified backup):
--   1. Deploy the previous app build first (it ignores these columns).
--   2. DROP INDEX IX_TblKnowledgeItem_Business_Validity ON dbo.TblKnowledgeItem;
--      DROP INDEX IX_TblKnowledgeItem_Business_Review ON dbo.TblKnowledgeItem;
--   3. ALTER TABLE dbo.TblKnowledgeItem DROP CONSTRAINT CK_TblKnowledgeItem_Status;
--      ALTER TABLE dbo.TblKnowledgeItem DROP CONSTRAINT CK_TblKnowledgeItem_Version;
--      ALTER TABLE dbo.TblKnowledgeItem DROP CONSTRAINT CK_TblKnowledgeItem_ValidityWindow;
--      ALTER TABLE dbo.TblKnowledgeItem DROP CONSTRAINT FK_TblKnowledgeItem_Supersedes;
--      ALTER TABLE dbo.TblKnowledgeItem DROP CONSTRAINT DF_TblKnowledgeItem_Status;
--      ALTER TABLE dbo.TblKnowledgeItem DROP CONSTRAINT DF_TblKnowledgeItem_Version;
--   4. ALTER TABLE dbo.TblKnowledgeItem DROP COLUMN
--        Status, Version, SupersedesKnowledgeItemID,
--        ValidFromUtc, ValidToUtc, ReviewAtUtc, AliasesJson;
--   5. DELETE FROM dbo.TblSchemaMigration WHERE Version = N'118';
-- Dropping the columns loses validity/alias data entered after this
-- migration; export TblKnowledgeItem first if that data must be kept.

IF COL_LENGTH(N'dbo.TblKnowledgeItem', N'Status') IS NULL
BEGIN
  ALTER TABLE dbo.TblKnowledgeItem
    ADD Status NVARCHAR(16) NOT NULL
      CONSTRAINT DF_TblKnowledgeItem_Status DEFAULT (N'ACTIVE');
END;
GO

IF COL_LENGTH(N'dbo.TblKnowledgeItem', N'Version') IS NULL
BEGIN
  ALTER TABLE dbo.TblKnowledgeItem
    ADD Version INT NOT NULL
      CONSTRAINT DF_TblKnowledgeItem_Version DEFAULT (1);
END;
GO

IF COL_LENGTH(N'dbo.TblKnowledgeItem', N'SupersedesKnowledgeItemID') IS NULL
BEGIN
  ALTER TABLE dbo.TblKnowledgeItem
    ADD SupersedesKnowledgeItemID UNIQUEIDENTIFIER NULL;
END;
GO

IF COL_LENGTH(N'dbo.TblKnowledgeItem', N'ValidFromUtc') IS NULL
BEGIN
  ALTER TABLE dbo.TblKnowledgeItem ADD ValidFromUtc DATETIME2 NULL;
END;
GO

IF COL_LENGTH(N'dbo.TblKnowledgeItem', N'ValidToUtc') IS NULL
BEGIN
  ALTER TABLE dbo.TblKnowledgeItem ADD ValidToUtc DATETIME2 NULL;
END;
GO

IF COL_LENGTH(N'dbo.TblKnowledgeItem', N'ReviewAtUtc') IS NULL
BEGIN
  ALTER TABLE dbo.TblKnowledgeItem ADD ReviewAtUtc DATETIME2 NULL;
END;
GO

IF COL_LENGTH(N'dbo.TblKnowledgeItem', N'AliasesJson') IS NULL
BEGIN
  ALTER TABLE dbo.TblKnowledgeItem ADD AliasesJson NVARCHAR(MAX) NULL;
END;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.check_constraints
  WHERE name = N'CK_TblKnowledgeItem_Status'
    AND parent_object_id = OBJECT_ID(N'dbo.TblKnowledgeItem')
)
BEGIN
  ALTER TABLE dbo.TblKnowledgeItem
    ADD CONSTRAINT CK_TblKnowledgeItem_Status
      CHECK (Status IN (N'ACTIVE', N'SUPERSEDED', N'ARCHIVED'));
END;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.check_constraints
  WHERE name = N'CK_TblKnowledgeItem_Version'
    AND parent_object_id = OBJECT_ID(N'dbo.TblKnowledgeItem')
)
BEGIN
  ALTER TABLE dbo.TblKnowledgeItem
    ADD CONSTRAINT CK_TblKnowledgeItem_Version CHECK (Version >= 1);
END;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.check_constraints
  WHERE name = N'CK_TblKnowledgeItem_ValidityWindow'
    AND parent_object_id = OBJECT_ID(N'dbo.TblKnowledgeItem')
)
BEGIN
  ALTER TABLE dbo.TblKnowledgeItem
    ADD CONSTRAINT CK_TblKnowledgeItem_ValidityWindow
      CHECK (
        ValidFromUtc IS NULL
        OR ValidToUtc IS NULL
        OR ValidFromUtc <= ValidToUtc
      );
END;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.foreign_keys
  WHERE name = N'FK_TblKnowledgeItem_Supersedes'
    AND parent_object_id = OBJECT_ID(N'dbo.TblKnowledgeItem')
)
BEGIN
  ALTER TABLE dbo.TblKnowledgeItem
    ADD CONSTRAINT FK_TblKnowledgeItem_Supersedes
      FOREIGN KEY (SupersedesKnowledgeItemID)
      REFERENCES dbo.TblKnowledgeItem (KnowledgeItemID)
      ON DELETE NO ACTION;
END;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_TblKnowledgeItem_Business_Validity'
    AND object_id = OBJECT_ID(N'dbo.TblKnowledgeItem')
)
BEGIN
  CREATE INDEX IX_TblKnowledgeItem_Business_Validity
    ON dbo.TblKnowledgeItem (BusinessID, Status, IsActive, ValidToUtc)
    INCLUDE (ValidFromUtc, ReviewAtUtc, Version, SupersedesKnowledgeItemID);
END;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_TblKnowledgeItem_Business_Review'
    AND object_id = OBJECT_ID(N'dbo.TblKnowledgeItem')
)
BEGIN
  CREATE INDEX IX_TblKnowledgeItem_Business_Review
    ON dbo.TblKnowledgeItem (BusinessID, ReviewAtUtc)
    INCLUDE (Status, IsActive, ValidToUtc);
END;
GO
