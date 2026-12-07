-- Diagnostic reply transport, separate from normal inbox and AI jobs.
IF COL_LENGTH(N'dbo.TblWhatsAppLiveTestAttempt',N'AiReplyClaimedAtUtc') IS NULL
BEGIN
 ALTER TABLE dbo.TblWhatsAppLiveTestAttempt ADD
  AiReplyClaimedAtUtc datetime2(3) NULL,
  AiGenerationAgentID uniqueidentifier NULL,
  AiGenerationEnabledAtUtc datetime2 NULL;
END;
GO
-- Evidence contains bounded synthetic reply text in addition to provider IDs.
ALTER TABLE dbo.TblWhatsAppLiveTestAttempt ALTER COLUMN EvidenceJson nvarchar(max) NOT NULL;
GO
