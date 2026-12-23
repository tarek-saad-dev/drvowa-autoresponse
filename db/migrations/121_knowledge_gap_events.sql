-- Milestone 5: knowledge-gap events + owner-approved knowledge drafts.
--
-- TblKnowledgeGapEvent records one row per reply-path knowledge failure
-- signal (retrieval miss / abstention / escalation / customer rephrase /
-- low score) so unanswered questions become a ranked owner queue instead
-- of silent complaints. Privacy shape: ONLY the search-normalized,
-- redacted, truncated question is stored (NormalizedQuestion, max 240
-- chars; long digit runs, emails and URLs are stripped in code before
-- insert) — never the raw customer message, never a phone number, and no
-- ContactID column exists. ConversationID is kept only so privacy purge /
-- workspace reset / workspace deletion can erase these rows with their
-- conversation.
--
-- TblKnowledgeGapDraft holds one generated draft per repeated-question
-- cluster (unique per business + cluster key). A draft is NEVER live
-- knowledge: approval creates an INACTIVE TblKnowledgeItem the owner must
-- still review and activate, and the placeholder answer must be replaced
-- by a human before approval (enforced in code). Rejected drafts stay as
-- rows so the same cluster is not re-proposed every week.
--
-- Derived operational data: workspace deletion removes both tables
-- (FK-safe order in delete-workspace.ts), privacy purge / workspace reset
-- delete gap events, and workspace snapshots never export either table
-- (strict schema has no gap field, so an import can never resurrect them).
-- Prepared only — NOT applied by this change. Apply with the normal
-- migration gate + verified backup, like every other migration. The reply
-- path fails open while these tables are absent.
--
-- Rollback / recovery (manual, only with explicit approval + verified backup):
--   1. Deploy the previous app build first (it ignores these tables;
--      gap recording fails open without them).
--   2. DROP TABLE dbo.TblKnowledgeGapDraft;
--      DROP TABLE dbo.TblKnowledgeGapEvent;
--   3. DELETE FROM dbo.TblSchemaMigration WHERE Version = N'121';
-- Dropping the tables loses gap history and unreviewed drafts; approved
-- knowledge items already created from drafts are unaffected.
IF OBJECT_ID(N'dbo.TblKnowledgeGapEvent', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblKnowledgeGapEvent (
    GapEventID UNIQUEIDENTIFIER NOT NULL
      CONSTRAINT DF_TblKnowledgeGapEvent_GapEventID DEFAULT NEWSEQUENTIALID(),
    BusinessID UNIQUEIDENTIFIER NOT NULL,
    -- Traceability + erasure linkage only; never shown to other tenants.
    ConversationID UNIQUEIDENTIFIER NULL,
    EventType NVARCHAR(32) NOT NULL,
    -- Search-normalized, redacted, truncated question. NOT raw text.
    NormalizedQuestion NVARCHAR(240) NOT NULL,
    -- SHA-256 of NormalizedQuestion, for exact-repeat counting.
    QuestionHash CHAR(64) NOT NULL,
    BestKeywordScore INT NULL,
    BestVectorSimilarity DECIMAL(6, 5) NULL,
    SelectedCount INT NOT NULL
      CONSTRAINT DF_TblKnowledgeGapEvent_SelectedCount DEFAULT (0),
    SelectionMode NVARCHAR(32) NULL,
    Reason NVARCHAR(64) NULL,
    CreatedAtUtc DATETIME2 NOT NULL
      CONSTRAINT DF_TblKnowledgeGapEvent_CreatedAtUtc DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_TblKnowledgeGapEvent PRIMARY KEY (GapEventID),
    CONSTRAINT CK_TblKnowledgeGapEvent_EventType CHECK (
      EventType IN (
        N'RETRIEVAL_MISS',
        N'ABSTENTION',
        N'ESCALATION',
        N'REPHRASE',
        N'LOW_SCORE'
      )
    ),
    CONSTRAINT CK_TblKnowledgeGapEvent_Question CHECK (
      LEN(LTRIM(RTRIM(NormalizedQuestion))) > 0
    ),
    CONSTRAINT CK_TblKnowledgeGapEvent_SelectedCount CHECK (
      SelectedCount >= 0
    ),
    CONSTRAINT FK_TblKnowledgeGapEvent_Business FOREIGN KEY (BusinessID)
      REFERENCES dbo.TblBusiness (BusinessID) ON DELETE NO ACTION,
    CONSTRAINT FK_TblKnowledgeGapEvent_Conversation
      FOREIGN KEY (ConversationID)
      REFERENCES dbo.TblConversation (ConversationID) ON DELETE NO ACTION
  );
END;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_TblKnowledgeGapEvent_Business_Created'
    AND object_id = OBJECT_ID(N'dbo.TblKnowledgeGapEvent')
)
BEGIN
  -- Weekly owner report + clustering window: one tenant, newest first.
  CREATE INDEX IX_TblKnowledgeGapEvent_Business_Created
    ON dbo.TblKnowledgeGapEvent (BusinessID, CreatedAtUtc DESC)
    INCLUDE (EventType, NormalizedQuestion, QuestionHash,
             BestKeywordScore, SelectedCount);
END;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_TblKnowledgeGapEvent_Business_Hash'
    AND object_id = OBJECT_ID(N'dbo.TblKnowledgeGapEvent')
)
BEGIN
  CREATE INDEX IX_TblKnowledgeGapEvent_Business_Hash
    ON dbo.TblKnowledgeGapEvent (BusinessID, QuestionHash, CreatedAtUtc DESC);
END;
GO

IF OBJECT_ID(N'dbo.TblKnowledgeGapDraft', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblKnowledgeGapDraft (
    DraftID UNIQUEIDENTIFIER NOT NULL
      CONSTRAINT DF_TblKnowledgeGapDraft_DraftID DEFAULT NEWSEQUENTIALID(),
    BusinessID UNIQUEIDENTIFIER NOT NULL,
    -- Stable cluster signature (hash of the cluster's stemmed tokens).
    ClusterKey CHAR(64) NOT NULL,
    Title NVARCHAR(300) NOT NULL,
    -- Template with a human-fill placeholder; never an invented answer.
    Content NVARCHAR(MAX) NOT NULL,
    Category NVARCHAR(32) NOT NULL,
    AliasesJson NVARCHAR(MAX) NULL,
    Cause NVARCHAR(32) NOT NULL,
    Volume INT NOT NULL
      CONSTRAINT DF_TblKnowledgeGapDraft_Volume DEFAULT (0),
    PriorityScore DECIMAL(10, 2) NOT NULL
      CONSTRAINT DF_TblKnowledgeGapDraft_PriorityScore DEFAULT (0),
    Status NVARCHAR(16) NOT NULL
      CONSTRAINT DF_TblKnowledgeGapDraft_Status DEFAULT (N'PENDING'),
    ApprovedKnowledgeItemID UNIQUEIDENTIFIER NULL,
    ReviewedByUserID UNIQUEIDENTIFIER NULL,
    ReviewedAtUtc DATETIME2 NULL,
    CreatedAtUtc DATETIME2 NOT NULL
      CONSTRAINT DF_TblKnowledgeGapDraft_CreatedAtUtc DEFAULT SYSUTCDATETIME(),
    UpdatedAtUtc DATETIME2 NOT NULL
      CONSTRAINT DF_TblKnowledgeGapDraft_UpdatedAtUtc DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_TblKnowledgeGapDraft PRIMARY KEY (DraftID),
    CONSTRAINT UQ_TblKnowledgeGapDraft_Business_Cluster
      UNIQUE (BusinessID, ClusterKey),
    CONSTRAINT CK_TblKnowledgeGapDraft_Category CHECK (
      Category IN (
        N'ABOUT', N'FAQ', N'SERVICE', N'POLICY', N'LOCATION_INFO', N'CUSTOM'
      )
    ),
    CONSTRAINT CK_TblKnowledgeGapDraft_Cause CHECK (
      Cause IN (
        N'MISSING', N'STALE', N'PHRASING', N'NOT_RETRIEVED', N'OUT_OF_SCOPE'
      )
    ),
    CONSTRAINT CK_TblKnowledgeGapDraft_Status CHECK (
      Status IN (N'PENDING', N'APPROVED', N'REJECTED')
    ),
    CONSTRAINT CK_TblKnowledgeGapDraft_Volume CHECK (Volume >= 0),
    CONSTRAINT FK_TblKnowledgeGapDraft_Business FOREIGN KEY (BusinessID)
      REFERENCES dbo.TblBusiness (BusinessID) ON DELETE NO ACTION,
    CONSTRAINT FK_TblKnowledgeGapDraft_ApprovedItem
      FOREIGN KEY (ApprovedKnowledgeItemID)
      REFERENCES dbo.TblKnowledgeItem (KnowledgeItemID) ON DELETE NO ACTION
  );
END;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_TblKnowledgeGapDraft_Business_Status'
    AND object_id = OBJECT_ID(N'dbo.TblKnowledgeGapDraft')
)
BEGIN
  CREATE INDEX IX_TblKnowledgeGapDraft_Business_Status
    ON dbo.TblKnowledgeGapDraft (BusinessID, Status, PriorityScore DESC)
    INCLUDE (Title, Cause, Volume, UpdatedAtUtc);
END;
GO
