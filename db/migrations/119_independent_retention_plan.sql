-- Plan only. These columns deliberately do not authorize legacy or new deletion.
IF COL_LENGTH(N'dbo.TblWhatsAppRetentionPreference',N'PlannedTextDays') IS NULL
 ALTER TABLE dbo.TblWhatsAppRetentionPreference ADD PlannedTextDays int NULL
 CONSTRAINT CK_WhatsAppRetention_PlannedTextDays CHECK (PlannedTextDays IN (7,30,90,180,365));
GO
IF COL_LENGTH(N'dbo.TblWhatsAppRetentionPreference',N'PlannedMediaDays') IS NULL
 ALTER TABLE dbo.TblWhatsAppRetentionPreference ADD PlannedMediaDays int NULL
 CONSTRAINT CK_WhatsAppRetention_PlannedMediaDays CHECK (PlannedMediaDays IN (7,30,90,180,365));
GO
IF COL_LENGTH(N'dbo.TblWhatsAppRetentionPreference',N'IndependentPlanUpdatedAtUtc') IS NULL
 ALTER TABLE dbo.TblWhatsAppRetentionPreference ADD IndependentPlanUpdatedAtUtc datetime2 NULL;
GO
