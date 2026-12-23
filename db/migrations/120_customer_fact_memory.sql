-- Milestone 4: per-customer fact memory (temporal invalidation, never
-- silent deletion). One row per learned fact about one WhatsApp contact of
-- one tenant. A fact is ACTIVE while ValidToUtc IS NULL (and ValidFromUtc
-- has passed); an UPDATE inserts the new fact and closes the old one with
-- ValidToUtc = now and SupersededByID pointing at its replacement, so the
-- full history and the source of every fact stay auditable (Zep/Graphiti
-- lesson: invalidate, do not delete; every fact traces to its episode).
-- Hard deletion happens only on explicit privacy erasure (forget request,
-- contact/workspace deletion, privacy purge, workspace reset).
--
-- FactType is an allowlist enforced in the DB as well as in code: only
-- operational preferences may be stored. Health/financial/religious/
-- political facts, card numbers, passwords and codes are rejected by the
-- application screener before insert; there is no column that could hold
-- them under another type.
--
-- Derived per-customer data: workspace deletion removes these rows (FK-safe
-- order in delete-workspace.ts), privacy purge / workspace reset delete
-- them, and workspace snapshots never export them (strict schema has no
-- customer-fact field, so an import can never resurrect them).
-- Prepared only — NOT applied by this change. Apply with the normal
-- migration gate + verified backup, like every other migration. The reply
-- path fails open while the table is absent.
--
-- Rollback / recovery (manual, only with explicit approval + verified backup):
--   1. Deploy the previous app build first (it ignores these tables;
--      customer-fact injection/extraction fail open without them).
--   2. DROP TABLE dbo.TblCustomerFactExtractionState;
--      DROP TABLE dbo.TblCustomerFact;
--   3. DELETE FROM dbo.TblSchemaMigration WHERE Version = N'120';
-- Dropping the tables loses learned customer facts; they are derived and
-- re-extracted from new conversations, never exported anywhere else.
IF OBJECT_ID(N'dbo.TblCustomerFact', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblCustomerFact (
    CustomerFactID UNIQUEIDENTIFIER NOT NULL
      CONSTRAINT DF_TblCustomerFact_CustomerFactID DEFAULT NEWSEQUENTIALID(),
    BusinessID UNIQUEIDENTIFIER NOT NULL,
    ContactID UNIQUEIDENTIFIER NOT NULL,
    FactType NVARCHAR(32) NOT NULL,
    FactValue NVARCHAR(500) NOT NULL,
    -- Where the fact came from: extracted from a conversation, entered or
    -- corrected by the owner in the dashboard, or derived by the system.
    Source NVARCHAR(16) NOT NULL,
    -- The conversation episode the fact was extracted from (NULL for owner
    -- edits). Provenance for audit; never used to authorize anything.
    SourceConversationID UNIQUEIDENTIFIER NULL,
    Confidence DECIMAL(4, 3) NOT NULL,
    ValidFromUtc DATETIME2 NOT NULL
      CONSTRAINT DF_TblCustomerFact_ValidFromUtc DEFAULT SYSUTCDATETIME(),
    -- NULL = still valid. Set (with SupersededByID for UPDATE) when the
    -- fact stops being true; the row itself is kept as history.
    ValidToUtc DATETIME2 NULL,
    SupersededByID UNIQUEIDENTIFIER NULL,
    CreatedAtUtc DATETIME2 NOT NULL
      CONSTRAINT DF_TblCustomerFact_CreatedAtUtc DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_TblCustomerFact PRIMARY KEY (CustomerFactID),
    CONSTRAINT CK_TblCustomerFact_FactType CHECK (
      FactType IN (
        N'PREFERRED_BRANCH',
        N'PREFERRED_BARBER',
        N'USUAL_SERVICE',
        N'COMMUNICATION_STYLE',
        N'COMPLAINT_RESOLUTION',
        N'STANDING_PROMISE'
      )
    ),
    CONSTRAINT CK_TblCustomerFact_Source CHECK (
      Source IN (N'CONVERSATION', N'OWNER_EDIT', N'SYSTEM')
    ),
    CONSTRAINT CK_TblCustomerFact_Confidence CHECK (
      Confidence >= 0 AND Confidence <= 1
    ),
    CONSTRAINT CK_TblCustomerFact_FactValue CHECK (
      LEN(LTRIM(RTRIM(FactValue))) > 0
    ),
    CONSTRAINT CK_TblCustomerFact_ValidityWindow CHECK (
      ValidToUtc IS NULL OR ValidFromUtc <= ValidToUtc
    ),
    CONSTRAINT CK_TblCustomerFact_NotSelfSuperseded CHECK (
      SupersededByID IS NULL OR SupersededByID <> CustomerFactID
    ),
    CONSTRAINT FK_TblCustomerFact_Business FOREIGN KEY (BusinessID)
      REFERENCES dbo.TblBusiness (BusinessID) ON DELETE NO ACTION,
    CONSTRAINT FK_TblCustomerFact_Contact FOREIGN KEY (ContactID)
      REFERENCES dbo.TblContact (ContactID) ON DELETE NO ACTION,
    CONSTRAINT FK_TblCustomerFact_SourceConversation
      FOREIGN KEY (SourceConversationID)
      REFERENCES dbo.TblConversation (ConversationID) ON DELETE NO ACTION,
    CONSTRAINT FK_TblCustomerFact_SupersededBy
      FOREIGN KEY (SupersededByID)
      REFERENCES dbo.TblCustomerFact (CustomerFactID) ON DELETE NO ACTION
  );
END;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_TblCustomerFact_Business_Contact_Active'
    AND object_id = OBJECT_ID(N'dbo.TblCustomerFact')
)
BEGIN
  -- Reply-path injection + owner list: one tenant, one contact, active first.
  CREATE INDEX IX_TblCustomerFact_Business_Contact_Active
    ON dbo.TblCustomerFact (BusinessID, ContactID, ValidToUtc, FactType)
    INCLUDE (FactValue, Source, SourceConversationID, Confidence,
             ValidFromUtc, SupersededByID, CreatedAtUtc);
END;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_TblCustomerFact_Business_Contact_Created'
    AND object_id = OBJECT_ID(N'dbo.TblCustomerFact')
)
BEGIN
  CREATE INDEX IX_TblCustomerFact_Business_Contact_Created
    ON dbo.TblCustomerFact (BusinessID, ContactID, CreatedAtUtc DESC);
END;
GO

-- Extraction watermark: how many AI-eligible text messages of this
-- conversation have already been folded into fact extraction, so the
-- post-send extraction runs in batches (conversation-segment close) and
-- never reprocesses the same messages. Derived state; deleted with the
-- facts on erasure/reset/workspace deletion.
IF OBJECT_ID(N'dbo.TblCustomerFactExtractionState', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblCustomerFactExtractionState (
    BusinessID UNIQUEIDENTIFIER NOT NULL,
    ContactID UNIQUEIDENTIFIER NOT NULL,
    ConversationID UNIQUEIDENTIFIER NOT NULL,
    ExtractedMessageCount INT NOT NULL
      CONSTRAINT DF_TblCustomerFactExtractionState_Count DEFAULT (0),
    LastExtractedAtUtc DATETIME2 NULL,
    CreatedAtUtc DATETIME2 NOT NULL
      CONSTRAINT DF_TblCustomerFactExtractionState_CreatedAtUtc
      DEFAULT SYSUTCDATETIME(),
    UpdatedAtUtc DATETIME2 NOT NULL
      CONSTRAINT DF_TblCustomerFactExtractionState_UpdatedAtUtc
      DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_TblCustomerFactExtractionState
      PRIMARY KEY (BusinessID, ConversationID),
    CONSTRAINT CK_TblCustomerFactExtractionState_Count
      CHECK (ExtractedMessageCount >= 0),
    CONSTRAINT FK_TblCustomerFactExtractionState_Business
      FOREIGN KEY (BusinessID)
      REFERENCES dbo.TblBusiness (BusinessID) ON DELETE NO ACTION,
    CONSTRAINT FK_TblCustomerFactExtractionState_Contact
      FOREIGN KEY (ContactID)
      REFERENCES dbo.TblContact (ContactID) ON DELETE NO ACTION,
    CONSTRAINT FK_TblCustomerFactExtractionState_Conversation
      FOREIGN KEY (ConversationID)
      REFERENCES dbo.TblConversation (ConversationID) ON DELETE NO ACTION
  );
END;
GO
