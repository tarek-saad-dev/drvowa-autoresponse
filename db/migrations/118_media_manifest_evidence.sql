-- Additive canonical media manifest. No rewrite/backfill of existing rows.
-- Coordinate order with pending 117_outbound_delivery_evidence.
IF COL_LENGTH(N'dbo.TblMessage',N'MediaSha256') IS NULL
 ALTER TABLE dbo.TblMessage ADD MediaSha256 binary(32) NULL;
GO
IF COL_LENGTH(N'dbo.TblMessage',N'MediaStoredAtUtc') IS NULL
 ALTER TABLE dbo.TblMessage ADD MediaStoredAtUtc datetime2 NULL;
GO
IF COL_LENGTH(N'dbo.TblMessage',N'MediaExpiredAtUtc') IS NULL
 ALTER TABLE dbo.TblMessage ADD MediaExpiredAtUtc datetime2 NULL;
GO
