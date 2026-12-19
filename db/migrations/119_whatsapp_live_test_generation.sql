-- Isolated AI generation job: no writes to customer conversations or normal AI jobs.
IF COL_LENGTH(N'dbo.TblWhatsAppLiveTestAttempt',N'AiGenerationJobID') IS NULL
BEGIN
 ALTER TABLE dbo.TblWhatsAppLiveTestAttempt ADD
  AiGenerationJobID uniqueidentifier NULL,
  AiGenerationClaimedAtUtc datetime2(3) NULL,
  AiGenerationStatus varchar(16) NULL,
  AiGeneratedAtUtc datetime2(3) NULL,
  AiGeneratedModel nvarchar(128) NULL,
  AiGeneratedReply nvarchar(1200) NULL,
  AiGenerationError varchar(64) NULL;
END;
GO
