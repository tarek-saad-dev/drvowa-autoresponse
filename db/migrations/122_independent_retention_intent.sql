-- Staged owner intent, not consent to execute deletion. Existing policies stay inactive.
IF COL_LENGTH(N'dbo.TblWhatsAppRetentionPreference',N'IndependentPolicyVersion') IS NULL
 ALTER TABLE dbo.TblWhatsAppRetentionPreference ADD IndependentPolicyVersion uniqueidentifier NULL;
GO
IF COL_LENGTH(N'dbo.TblWhatsAppRetentionPreference',N'IndependentIntentAtUtc') IS NULL
 ALTER TABLE dbo.TblWhatsAppRetentionPreference ADD IndependentIntentAtUtc datetime2 NULL;
GO
IF COL_LENGTH(N'dbo.TblWhatsAppRetentionPreference',N'IndependentIntentByUserID') IS NULL
 ALTER TABLE dbo.TblWhatsAppRetentionPreference ADD IndependentIntentByUserID uniqueidentifier NULL;
GO
IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblWhatsAppRetentionPreference') AND name=N'CK_IndependentRetention_Intent')
 ALTER TABLE dbo.TblWhatsAppRetentionPreference WITH CHECK ADD CONSTRAINT CK_IndependentRetention_Intent CHECK (
 (IndependentIntentAtUtc IS NULL AND IndependentIntentByUserID IS NULL)
 OR (IndependentIntentAtUtc IS NOT NULL AND IndependentIntentByUserID IS NOT NULL AND IndependentPolicyVersion IS NOT NULL AND (PlannedTextDays IS NOT NULL OR PlannedMediaDays IS NOT NULL)));
GO
