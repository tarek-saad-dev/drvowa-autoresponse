-- Additive, nullable proof on canonical message; never backfill inferred delivery.
IF COL_LENGTH(N'dbo.TblMessage',N'OutboundDeliveredAtUtc') IS NULL
  ALTER TABLE dbo.TblMessage ADD OutboundDeliveredAtUtc datetime2 NULL;
GO
