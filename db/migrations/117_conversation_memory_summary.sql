-- Milestone 1: rolling conversation summary + deterministic slots.
-- One row per (business, conversation). SummaryText is the structured,
-- numeric-redacted summary (طلب العميل / ما تقرر / المفتوح) of messages older
-- than the verbatim history window; SummarizedMessageCount is how many
-- oldest AI-eligible text messages have been folded into it; SlotsJson holds
-- customer-stated preferences (branch/service/requested time/name) extracted
-- deterministically, separately from the summary text.
-- Derived data: privacy purge / workspace reset delete these rows, and reads
-- join VwPrivacyVisibleConversation. No backfill: rows appear lazily on the
-- first post-send refresh of a long conversation.
IF OBJECT_ID(N'dbo.TblConversationMemory', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.TblConversationMemory (
    BusinessID UNIQUEIDENTIFIER NOT NULL,
    ConversationID UNIQUEIDENTIFIER NOT NULL,
    SummaryText NVARCHAR(1200) NOT NULL,
    SummarizedMessageCount INT NOT NULL
      CONSTRAINT DF_TblConversationMemory_Count DEFAULT (0),
    SlotsJson NVARCHAR(1000) NOT NULL
      CONSTRAINT DF_TblConversationMemory_Slots DEFAULT (N'{}'),
    CreatedAtUtc DATETIME2 NOT NULL
      CONSTRAINT DF_TblConversationMemory_CreatedAtUtc DEFAULT SYSUTCDATETIME(),
    UpdatedAtUtc DATETIME2 NOT NULL
      CONSTRAINT DF_TblConversationMemory_UpdatedAtUtc DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_TblConversationMemory PRIMARY KEY (BusinessID, ConversationID),
    CONSTRAINT CK_TblConversationMemory_Count CHECK (SummarizedMessageCount >= 0),
    CONSTRAINT CK_TblConversationMemory_SlotsJson CHECK (ISJSON(SlotsJson) = 1),
    CONSTRAINT FK_TblConversationMemory_Business FOREIGN KEY (BusinessID)
      REFERENCES dbo.TblBusiness (BusinessID) ON DELETE NO ACTION,
    CONSTRAINT FK_TblConversationMemory_Conversation FOREIGN KEY (ConversationID)
      REFERENCES dbo.TblConversation (ConversationID) ON DELETE NO ACTION
  );
END;
GO
