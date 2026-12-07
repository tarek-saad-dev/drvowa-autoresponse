-- Additive independent tombstones. No backfill and no expiry activation.
IF COL_LENGTH(N'dbo.TblMessage',N'TextExpiredAtUtc') IS NULL
 ALTER TABLE dbo.TblMessage ADD TextExpiredAtUtc datetime2 NULL;
GO
IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblMessage') AND name=N'CK_TblMessage_TextExpiryFence')
 ALTER TABLE dbo.TblMessage WITH CHECK ADD CONSTRAINT CK_TblMessage_TextExpiryFence CHECK (TextExpiredAtUtc IS NULL OR TextContent IS NULL);
GO
IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblMessage') AND name=N'CK_TblMessage_MediaExpiryFence')
 ALTER TABLE dbo.TblMessage WITH CHECK ADD CONSTRAINT CK_TblMessage_MediaExpiryFence CHECK (MediaExpiredAtUtc IS NULL OR
 (MediaStorageKey IS NULL AND MediaMimeType IS NULL AND MediaFileName IS NULL AND MediaSizeBytes IS NULL AND MediaSha256 IS NULL AND MediaStoredAtUtc IS NULL AND MediaStorageBackend IS NULL));
GO
