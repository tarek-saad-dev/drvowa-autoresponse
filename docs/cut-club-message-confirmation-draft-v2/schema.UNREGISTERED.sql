-- UNREGISTERED DRAFT. Isolated SQL proof only. No migration number, no production application.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.TblCutClubMessageConfirmation',N'U') IS NULL
  THROW 51000, 'v1 confirmation schema prerequisite unavailable', 1;
IF OBJECT_ID(N'dbo.TblCutClubMessageConfirmationV2',N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblCutClubMessageConfirmationV2 (
    ChallengeID UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_CutClubMessageConfirmationV2 PRIMARY KEY,
    TenantID UNIQUEIDENTIFIER NOT NULL,
    BusinessID UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.TblBusiness(BusinessID),
    IntegrationID UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.TblIntegration(IntegrationID),
    ChannelID UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.TblChannelConnection(ChannelConnectionID),
    AccountKey NVARCHAR(256) COLLATE Latin1_General_100_BIN2 NOT NULL,
    DestinationPhone NVARCHAR(20) COLLATE Latin1_General_100_BIN2 NOT NULL,
    RequestID UNIQUEIDENTIFIER NOT NULL,
    PhoneNormalized NVARCHAR(20) COLLATE Latin1_General_100_BIN2 NOT NULL,
    Purpose NVARCHAR(24) NOT NULL,
    ReferenceDigest CHAR(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
    Status VARCHAR(16) NOT NULL,
    CreatedAtUtc DATETIME2(3) NOT NULL,
    ExpiresAtUtc DATETIME2(3) NOT NULL,
    InboundAtUtc DATETIME2(3) NULL,
    ConfirmedAtUtc DATETIME2(3) NULL,
    ConsumedAtUtc DATETIME2(3) NULL,
    InboundProviderMessageID NVARCHAR(256) COLLATE Latin1_General_100_BIN2 NULL,
    CONSTRAINT UQ_CutClubMessageConfirmationV2_Request UNIQUE(IntegrationID,RequestID),
    CONSTRAINT UQ_CutClubMessageConfirmationV2_Digest UNIQUE(ReferenceDigest),
    CONSTRAINT CK_CutClubMessageConfirmationV2_Purpose CHECK(Purpose IN (N'LOGIN',N'CUT_CLUB_SIGNUP')),
    CONSTRAINT CK_CutClubMessageConfirmationV2_Expiry CHECK(ExpiresAtUtc>CreatedAtUtc AND ExpiresAtUtc<=DATEADD(SECOND,120,CreatedAtUtc)),
    CONSTRAINT CK_CutClubMessageConfirmationV2_State CHECK(
      (Status='PENDING' AND InboundAtUtc IS NULL AND ConfirmedAtUtc IS NULL AND ConsumedAtUtc IS NULL AND InboundProviderMessageID IS NULL)
      OR (Status='CONFIRMED' AND InboundProviderMessageID IS NOT NULL AND InboundAtUtc IS NOT NULL AND ConfirmedAtUtc IS NOT NULL AND ConsumedAtUtc IS NULL
          AND CreatedAtUtc<=InboundAtUtc AND InboundAtUtc<=ConfirmedAtUtc AND ConfirmedAtUtc<ExpiresAtUtc)
      OR (Status='CONSUMED' AND InboundProviderMessageID IS NOT NULL AND InboundAtUtc IS NOT NULL AND ConfirmedAtUtc IS NOT NULL AND ConsumedAtUtc IS NOT NULL
          AND CreatedAtUtc<=InboundAtUtc AND InboundAtUtc<=ConfirmedAtUtc AND ConfirmedAtUtc<=ConsumedAtUtc AND ConsumedAtUtc<ExpiresAtUtc))
  );
  CREATE UNIQUE INDEX UX_CutClubMessageConfirmationV2_Inbound ON dbo.TblCutClubMessageConfirmationV2(ChannelID,InboundProviderMessageID) WHERE InboundProviderMessageID IS NOT NULL;
  CREATE INDEX IX_CutClubMessageConfirmationV2_Limit ON dbo.TblCutClubMessageConfirmationV2(BusinessID,PhoneNormalized,CreatedAtUtc DESC);
END;
COMMIT TRANSACTION;
