-- Default off. Configuration changes invalidate active attempts by revision.
IF COL_LENGTH(N'dbo.TblWhatsAppLiveTestConfig',N'Enabled') IS NULL
BEGIN
 ALTER TABLE dbo.TblWhatsAppLiveTestConfig ADD
  Enabled bit NOT NULL CONSTRAINT DF_WhatsAppLiveTestConfig_Enabled DEFAULT 0,
  DiagnosticChannelConnectionID uniqueidentifier NULL;
 ALTER TABLE dbo.TblWhatsAppLiveTestConfig ADD CONSTRAINT CK_WhatsAppLiveTestConfig_EnabledBinding
  CHECK (Enabled=0 OR (PhoneE164 IS NOT NULL AND DiagnosticChannelConnectionID IS NOT NULL));
END;
GO
