-- Optional tenant-specific advisory budget; not a plan entitlement or write limit.
IF COL_LENGTH(N'dbo.TblWhatsAppRetentionPreference',N'StorageBudgetGiB') IS NULL
 ALTER TABLE dbo.TblWhatsAppRetentionPreference ADD StorageBudgetGiB int NULL
 CONSTRAINT CK_WhatsAppStorageBudgetGiB CHECK (StorageBudgetGiB IN (1,5,10,25,50));
GO
