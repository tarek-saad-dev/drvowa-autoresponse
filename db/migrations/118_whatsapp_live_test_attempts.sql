-- Only synthetic readiness attempts; no customer message or auth-session deletion.
IF OBJECT_ID(N'dbo.TblWhatsAppLiveTestAttempt', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblWhatsAppLiveTestAttempt (
    Token char(48) NOT NULL CONSTRAINT PK_WhatsAppLiveTestAttempt PRIMARY KEY,
    PublicID uniqueidentifier NOT NULL CONSTRAINT DF_WhatsAppLiveTestAttempt_PublicID DEFAULT NEWID(),
    BusinessID uniqueidentifier NOT NULL,
    ChannelConnectionID uniqueidentifier NOT NULL,
    ConfigRevision int NOT NULL,
    ChallengeJson nvarchar(4000) NOT NULL,
    EvidenceJson nvarchar(max) NOT NULL CONSTRAINT DF_WhatsAppLiveTestAttempt_Evidence DEFAULT N'{}',
    Revision int NOT NULL CONSTRAINT DF_WhatsAppLiveTestAttempt_Revision DEFAULT 0,
    CreatedAtUtc datetime2(3) NOT NULL,
    ExpiresAtUtc datetime2(3) NOT NULL,
    OutboundClaimedAtUtc datetime2(3) NULL,
    InboundClaimedAtUtc datetime2(3) NULL,
    CONSTRAINT UQ_WhatsAppLiveTestAttempt_PublicID UNIQUE (PublicID),
    CONSTRAINT CK_WhatsAppLiveTestAttempt_Ttl CHECK (ExpiresAtUtc > CreatedAtUtc AND DATEDIFF(second,CreatedAtUtc,ExpiresAtUtc)<=90),
    CONSTRAINT CK_WhatsAppLiveTestAttempt_Json CHECK (ISJSON(ChallengeJson)=1 AND ISJSON(EvidenceJson)=1)
  );
  CREATE INDEX IX_WhatsAppLiveTestAttempt_BusinessCreated ON dbo.TblWhatsAppLiveTestAttempt(BusinessID,CreatedAtUtc DESC);
  CREATE INDEX IX_WhatsAppLiveTestAttempt_Expiry ON dbo.TblWhatsAppLiveTestAttempt(ExpiresAtUtc);
END;
GO
