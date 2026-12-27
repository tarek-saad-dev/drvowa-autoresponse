-- DRAFT ONLY: reviewed, additive, idempotent schema for the optional inbound confirmation path.
-- Do not put in automatic production migration registry until release gates are satisfied.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.TblCutClubMessageConfirmation',N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblCutClubMessageConfirmation (
    ChallengeID UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_CutClubMessageConfirmation PRIMARY KEY,
    BusinessID UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.TblBusiness(BusinessID),
    IntegrationID UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.TblIntegration(IntegrationID),
    ChannelConnectionID UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.TblChannelConnection(ChannelConnectionID),
    ExternalAccountKey NVARCHAR(256) COLLATE Latin1_General_100_BIN2 NOT NULL,
    RequestID UNIQUEIDENTIFIER NOT NULL,
    PhoneNormalized NVARCHAR(20) COLLATE Latin1_General_100_BIN2 NOT NULL,
    Purpose NVARCHAR(24) NOT NULL,
    ReferenceDigest CHAR(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
    Status VARCHAR(16) NOT NULL,
    CreatedAtUtc DATETIME2 NOT NULL,
    ExpiresAtUtc DATETIME2 NOT NULL,
    ConfirmedAtUtc DATETIME2 NULL,
    ConsumedAtUtc DATETIME2 NULL,
    InboundProviderMessageID NVARCHAR(256) COLLATE Latin1_General_100_BIN2 NULL,
    CONSTRAINT UQ_CutClubMessageConfirmation_Request UNIQUE(IntegrationID, RequestID),
    CONSTRAINT UQ_CutClubMessageConfirmation_Digest UNIQUE(ReferenceDigest),
    CONSTRAINT CK_CutClubMessageConfirmation_Purpose CHECK(Purpose IN (N'LOGIN',N'CUT_CLUB_SIGNUP')),
    CONSTRAINT CK_CutClubMessageConfirmation_Expiry CHECK(ExpiresAtUtc>CreatedAtUtc AND ExpiresAtUtc<=DATEADD(SECOND,120,CreatedAtUtc)),
    CONSTRAINT CK_CutClubMessageConfirmation_State CHECK(
      (Status='PENDING' AND ConfirmedAtUtc IS NULL AND ConsumedAtUtc IS NULL AND InboundProviderMessageID IS NULL)
      OR (Status='CONFIRMED' AND ConfirmedAtUtc IS NOT NULL AND ConsumedAtUtc IS NULL AND InboundProviderMessageID IS NOT NULL)
      OR (Status='CONSUMED' AND ConfirmedAtUtc IS NOT NULL AND ConsumedAtUtc IS NOT NULL AND InboundProviderMessageID IS NOT NULL)
    )
  );
  CREATE UNIQUE INDEX UX_CutClubMessageConfirmation_Inbound ON dbo.TblCutClubMessageConfirmation(ChannelConnectionID,InboundProviderMessageID) WHERE InboundProviderMessageID IS NOT NULL;
  CREATE INDEX IX_CutClubMessageConfirmation_Limit ON dbo.TblCutClubMessageConfirmation(BusinessID,PhoneNormalized,CreatedAtUtc DESC);
END;
COMMIT TRANSACTION;
