-- WhatsApp disconnect / open-incident alert notifications.
--
-- TblReliabilityIncident (migration 026) already records *that* a WhatsApp
-- session disconnected or a runtime incident opened, but nobody was paged:
-- the only surface was the admin list. This table is the durable
-- notification ledger for paging the customer owner and platform admins:
-- one row per (incident, audience, channel, stage), which is also the
-- dedupe key — a stage can never page twice, and escalation stages
-- (INITIAL / ESCALATION_1H / ESCALATION_24H / ESCALATION_72H / RECOVERED)
-- are decided by whatsapp-disconnect-alert-policy.ts.
--
-- Channels: EMAIL (owner / platform-admin mailbox), WHATSAPP (only via a
-- *different*, currently healthy channel of the same business — never via
-- another tenant, and never via the disconnected session itself), IN_APP
-- (the row records that the incident is visible in the customer
-- reliability page / admin alerts list).
--
-- Privacy shape: no recipient address, phone number, message body, or
-- account key is stored. Recipients are resolved at delivery time from
-- TblBusinessMember / TblPlatformAdmin; only the outcome code is kept.
--
-- Derived operational data tied to a tenant: workspace deletion removes
-- this table before TblReliabilityIncident (FK-safe order in
-- delete-workspace.ts). Workspace snapshots never export it.
--
-- Prepared only — NOT applied by this change. Apply with the normal
-- migration gate + verified backup, like every other migration. Alert
-- planning/delivery fails open while this table is absent, and incident
-- recording (026) is unaffected.
--
-- Rollback / recovery (manual, only with explicit approval + verified backup):
--   1. Deploy the previous app build first (it ignores this table).
--   2. DROP TABLE dbo.TblWhatsAppDisconnectAlertNotification;
--   3. DELETE FROM dbo.TblSchemaMigration WHERE Version = N'122';
-- Dropping the table loses notification history only; incidents remain.
IF OBJECT_ID(N'dbo.TblWhatsAppDisconnectAlertNotification', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblWhatsAppDisconnectAlertNotification (
    NotificationID UNIQUEIDENTIFIER NOT NULL
      CONSTRAINT DF_TblWaDiscAlert_NotificationID DEFAULT NEWSEQUENTIALID(),
    BusinessID UNIQUEIDENTIFIER NOT NULL,
    IncidentID UNIQUEIDENTIFIER NOT NULL,
    Audience NVARCHAR(16) NOT NULL,
    Channel NVARCHAR(16) NOT NULL,
    Stage NVARCHAR(24) NOT NULL,
    Status NVARCHAR(16) NOT NULL
      CONSTRAINT DF_TblWaDiscAlert_Status DEFAULT N'PENDING',
    Attempts INT NOT NULL
      CONSTRAINT DF_TblWaDiscAlert_Attempts DEFAULT (0),
    NotBeforeUtc DATETIME2 NOT NULL
      CONSTRAINT DF_TblWaDiscAlert_NotBeforeUtc DEFAULT SYSUTCDATETIME(),
    ClaimedAtUtc DATETIME2 NULL,
    SentAtUtc DATETIME2 NULL,
    LastErrorCode NVARCHAR(80) NULL,
    CreatedAtUtc DATETIME2 NOT NULL
      CONSTRAINT DF_TblWaDiscAlert_CreatedAtUtc DEFAULT SYSUTCDATETIME(),
    UpdatedAtUtc DATETIME2 NOT NULL
      CONSTRAINT DF_TblWaDiscAlert_UpdatedAtUtc DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_TblWhatsAppDisconnectAlertNotification
      PRIMARY KEY (NotificationID),
    CONSTRAINT UQ_TblWaDiscAlert_Incident_Audience_Channel_Stage
      UNIQUE (IncidentID, Audience, Channel, Stage),
    CONSTRAINT CK_TblWaDiscAlert_Audience
      CHECK (Audience IN (N'CUSTOMER', N'ADMIN')),
    CONSTRAINT CK_TblWaDiscAlert_Channel
      CHECK (Channel IN (N'EMAIL', N'WHATSAPP', N'IN_APP')),
    CONSTRAINT CK_TblWaDiscAlert_Stage
      CHECK (Stage IN (N'INITIAL', N'ESCALATION_1H', N'ESCALATION_24H',
                       N'ESCALATION_72H', N'RECOVERED')),
    CONSTRAINT CK_TblWaDiscAlert_Status
      CHECK (Status IN (N'PENDING', N'SENDING', N'SENT', N'FAILED',
                        N'UNKNOWN', N'SKIPPED')),
    CONSTRAINT FK_TblWaDiscAlert_Business
      FOREIGN KEY (BusinessID) REFERENCES dbo.TblBusiness (BusinessID),
    CONSTRAINT FK_TblWaDiscAlert_Incident
      FOREIGN KEY (IncidentID)
      REFERENCES dbo.TblReliabilityIncident (IncidentID)
  );
END;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes
               WHERE object_id = OBJECT_ID(N'dbo.TblWhatsAppDisconnectAlertNotification')
                 AND name = N'IX_TblWaDiscAlert_Due')
  CREATE INDEX IX_TblWaDiscAlert_Due
    ON dbo.TblWhatsAppDisconnectAlertNotification (Status, NotBeforeUtc)
    INCLUDE (BusinessID, IncidentID, Audience, Channel, Stage, Attempts);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes
               WHERE object_id = OBJECT_ID(N'dbo.TblWhatsAppDisconnectAlertNotification')
                 AND name = N'IX_TblWaDiscAlert_Business')
  CREATE INDEX IX_TblWaDiscAlert_Business
    ON dbo.TblWhatsAppDisconnectAlertNotification (BusinessID, CreatedAtUtc DESC)
    INCLUDE (IncidentID, Audience, Channel, Stage, Status, SentAtUtc);
GO
