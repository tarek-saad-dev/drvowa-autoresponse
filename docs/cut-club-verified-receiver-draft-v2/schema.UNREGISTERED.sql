-- UNREGISTERED DESIGN DRAFT. Never apply to production or existing databases.
-- Independent verifier must observe the exact authenticated channel self-identity.
-- This provider has no authoritative unmasked self-phone field in channel row.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID(N'dbo.TblBusiness',N'U') IS NULL OR OBJECT_ID(N'dbo.TblIntegration',N'U') IS NULL
 OR OBJECT_ID(N'dbo.TblChannelConnection',N'U') IS NULL
 THROW 51001,'Receiver mapping prerequisites not available',1;
IF OBJECT_ID(N'dbo.TblCutClubVerifiedReceiverV2',N'U') IS NOT NULL
 THROW 51002,'Receiver mapping schema already exists; inspect instead of mutating',1;
CREATE TABLE dbo.TblCutClubVerifiedReceiverV2(
 MappingID UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_CutClubVerifiedReceiverV2 PRIMARY KEY,
 TenantID UNIQUEIDENTIFIER NOT NULL, -- external Casher tenant UUID, pinned by reviewed enrollment
 BusinessID UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.TblBusiness(BusinessID),
 IntegrationID UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.TblIntegration(IntegrationID),
 ChannelID UNIQUEIDENTIFIER NOT NULL REFERENCES dbo.TblChannelConnection(ChannelConnectionID),
 AccountKey NVARCHAR(256) COLLATE Latin1_General_100_BIN2 NOT NULL,
 DestinationPhone VARCHAR(15) COLLATE Latin1_General_100_BIN2 NOT NULL,
 ObservedSelfJid VARCHAR(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
 EvidenceDigest CHAR(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
 VerifierKeyID VARCHAR(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
 Signature VARCHAR(86) COLLATE Latin1_General_100_BIN2 NOT NULL,
 ObservedAtUtc DATETIME2(3) NOT NULL, ExpiresAtUtc DATETIME2(3) NOT NULL,
 Status VARCHAR(16) NOT NULL,
 CONSTRAINT CK_CutClubVerifiedReceiverV2_Identity CHECK(
  LEN(AccountKey)>0 AND LEN(DestinationPhone) BETWEEN 8 AND 15
  AND DestinationPhone LIKE '[1-9]%' AND DestinationPhone NOT LIKE '%[^0-9]%'
  AND ObservedSelfJid=DestinationPhone+'@s.whatsapp.net'),
 CONSTRAINT CK_CutClubVerifiedReceiverV2_Proof CHECK(
  LEN(EvidenceDigest)=64 AND EvidenceDigest NOT LIKE '%[^a-f0-9]%'
  AND LEN(VerifierKeyID) BETWEEN 1 AND 64 AND VerifierKeyID NOT LIKE '%[^A-Za-z0-9_-]%'
  AND LEN(Signature)=86 AND Signature NOT LIKE '%[^A-Za-z0-9_-]%'),
 CONSTRAINT CK_CutClubVerifiedReceiverV2_Expiry CHECK(
  ExpiresAtUtc>ObservedAtUtc AND DATEDIFF_BIG(MILLISECOND,ObservedAtUtc,ExpiresAtUtc)<=300000),
 CONSTRAINT CK_CutClubVerifiedReceiverV2_Status CHECK(Status IN('ACTIVE','REVOKED'))
);
-- V2 supports one reviewed active receiving pair per external tenant; neither
-- an integration nor a receiving channel can be enrolled to another tenant.
CREATE UNIQUE INDEX UX_CutClubVerifiedReceiverV2_Tenant ON dbo.TblCutClubVerifiedReceiverV2(TenantID) WHERE Status='ACTIVE';
CREATE UNIQUE INDEX UX_CutClubVerifiedReceiverV2_Integration ON dbo.TblCutClubVerifiedReceiverV2(IntegrationID) WHERE Status='ACTIVE';
CREATE UNIQUE INDEX UX_CutClubVerifiedReceiverV2_Channel ON dbo.TblCutClubVerifiedReceiverV2(ChannelID) WHERE Status='ACTIVE';
COMMIT TRANSACTION;
