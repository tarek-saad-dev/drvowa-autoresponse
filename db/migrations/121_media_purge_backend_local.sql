-- Record physical backend on the existing durable purge queue. No data rewrite.
IF COL_LENGTH(N'dbo.TblWhatsAppMediaPurge',N'StorageBackend') IS NULL
 ALTER TABLE dbo.TblWhatsAppMediaPurge ADD StorageBackend nvarchar(16) NULL;
GO
IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblWhatsAppMediaPurge') AND name=N'CK_WhatsAppMediaPurge_Backend_LocalOnly')
 ALTER TABLE dbo.TblWhatsAppMediaPurge WITH CHECK ADD CONSTRAINT CK_WhatsAppMediaPurge_Backend_LocalOnly CHECK (StorageBackend IS NULL OR StorageBackend COLLATE Latin1_General_100_BIN2=N'LOCAL');
GO
