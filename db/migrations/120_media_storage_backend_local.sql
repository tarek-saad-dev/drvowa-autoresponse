-- Additive routing metadata. No backfill or object-store activation.
-- NULL is legacy local. Explicit LOCAL is the only allowed new location.
IF COL_LENGTH(N'dbo.TblMessage',N'MediaStorageBackend') IS NULL
 ALTER TABLE dbo.TblMessage ADD MediaStorageBackend nvarchar(16) NULL;
GO
IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblMessage') AND name=N'CK_TblMessage_MediaStorageBackend_LocalOnly')
 ALTER TABLE dbo.TblMessage WITH CHECK ADD CONSTRAINT CK_TblMessage_MediaStorageBackend_LocalOnly CHECK (MediaStorageBackend IS NULL OR MediaStorageBackend COLLATE Latin1_General_100_BIN2=N'LOCAL');
GO
