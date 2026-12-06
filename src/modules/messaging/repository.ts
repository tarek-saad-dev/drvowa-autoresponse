import { OTP_INBOX_MARKER } from "@/modules/otp/redaction";
import { OPEN_ESCALATION_SQL } from "@/modules/escalations/open-escalation-sql";
import { randomUUID } from "node:crypto";

import {
  isMissingObjectError,
  isUniqueViolationError,
  query,
  sql,
  type TransactionClient,
} from "@/lib/db";
import { normalizeUuid } from "@/lib/ids/uuid";
import { deriveAiReplyHealth, AI_REPLY_HEALTH_WINDOW_MS, AI_REPLY_STALL_MS } from "@/modules/ai/reply-health";
import type {
  ChannelConnection,
  Contact,
  Conversation,
  ConversationListItem,
  Message,
  MessageContentType,
  MessageDirection,
  MessageOrigin,
} from "@/types/domain";

type ChannelRow = {
  ChannelConnectionID: string;
  BusinessID: string;
  LocationID: string | null;
  Channel: string;
  Provider: string;
  ExternalAccountKey: string | null;
  DisplayName: string | null;
  MaskedPhone: string | null;
  Status: string;
  IsActive: boolean | number;
  RuntimeEngine?: string | null;
  WhatsAppHistoryImportEnabled?: boolean | number | null;
  WhatsAppResetAtUtc?: Date | null;
  CreatedAtUtc: Date;
  UpdatedAtUtc: Date;
};

type ContactRow = {
  ContactID: string;
  BusinessID: string;
  ChannelConnectionID: string;
  ExternalContactKey: string;
  DisplayName: string | null;
  PhoneNormalized: string | null;
  CreatedAtUtc: Date;
  UpdatedAtUtc: Date;
};

type ConversationRow = {
  ConversationID: string;
  BusinessID: string;
  ChannelConnectionID: string;
  ContactID: string;
  Status: string;
  LastMessageAtUtc: Date | null;
  LastInboundAtUtc: Date | null;
  LastOutboundAtUtc: Date | null;
  LastReadAtUtc?: Date | null;
  IsArchived?: boolean | number;
  IsPinned?: boolean | number;
  CreatedAtUtc: Date;
  UpdatedAtUtc: Date;
};

type MessageRow = {
  MessageID: string;
  BusinessID: string;
  ConversationID: string;
  ChannelConnectionID: string;
  ContactID: string;
  Direction: string;
  Provider: string;
  ProviderMessageID: string;
  ContentType: string;
  TextContent: string | null;
  Origin?: string | null;
  ActorUserID?: string | null;
  ActorName?: string | null;
  MediaMimeType?: string | null;
  MediaFileName?: string | null;
  MediaSizeBytes?: number | null;
  MediaStorageKey?: string | null;
  QuotedProviderMessageID?: string | null;
  IsHistorical?: boolean | number;
  OutboundDeliveredAtUtc?: Date | null;
  ProviderTimestampUtc: Date | null;
  ReceivedAtUtc: Date;
  CreatedAtUtc: Date;
};

type ConversationListRow = ConversationRow & {
  ContactExternalKey: string;
  ContactDisplayName: string | null;
  ContactPhoneNormalized: string | null;
  LastMessagePreview: string | null;
  LastMessageDirection: string | null;
  AiMode: string | null;
  AiPauseReason: string | null;
  AutoReplyEnabled: boolean | number | null;
  AiEnabledAtUtc: Date | null;
  LastInboundReceivedAtUtc: Date | null;
  LastInboundContentType: string | null;
  AnsweredAfterLastInbound: boolean | number | null;
  LastInboundJobStatus: string | null;
  LastInboundJobErrorCode: string | null;
  LastInboundJobNotBeforeUtc: Date | null;
  HasOpenEscalation: boolean | number | null;
  FollowUpPhase: string | null;
  AiLastHumanReplyAtUtc: Date | null;
  EscalationLastHumanReplyAtUtc: Date | null;
  AiPausedAtUtc: Date | null;
};

function mapChannel(row: ChannelRow): ChannelConnection {
  return {
    channelConnectionId: normalizeUuid(row.ChannelConnectionID),
    businessId: normalizeUuid(row.BusinessID),
    locationId: row.LocationID ? normalizeUuid(row.LocationID) : null,
    channel: row.Channel,
    provider: row.Provider,
    externalAccountKey: row.ExternalAccountKey,
    displayName: row.DisplayName,
    maskedPhone: row.MaskedPhone,
    status: row.Status as ChannelConnection["status"],
    isActive: Boolean(row.IsActive),
    runtimeEngine: row.RuntimeEngine === "BAILEYS_V7" ? "BAILEYS_V7" : "BAILEYS_V6",
    whatsappHistoryImportEnabled: row.WhatsAppHistoryImportEnabled == null ? null : Boolean(row.WhatsAppHistoryImportEnabled),
    whatsappResetAtUtc: row.WhatsAppResetAtUtc ?? null,
    compatibilityStatus: null,
    compatibilityReason: null,
    compatibilityUpdatedAt: null,
    recommendedRuntimeEngine: null,
    createdAtUtc: row.CreatedAtUtc,
    updatedAtUtc: row.UpdatedAtUtc,
  };
}

function mapContact(row: ContactRow): Contact {
  return {
    contactId: normalizeUuid(row.ContactID),
    businessId: normalizeUuid(row.BusinessID),
    channelConnectionId: normalizeUuid(row.ChannelConnectionID),
    externalContactKey: row.ExternalContactKey,
    displayName: row.DisplayName,
    phoneNormalized: row.PhoneNormalized,
    createdAtUtc: row.CreatedAtUtc,
    updatedAtUtc: row.UpdatedAtUtc,
  };
}

function mapConversation(row: ConversationRow): Conversation {
  return {
    conversationId: normalizeUuid(row.ConversationID),
    businessId: normalizeUuid(row.BusinessID),
    channelConnectionId: normalizeUuid(row.ChannelConnectionID),
    contactId: normalizeUuid(row.ContactID),
    status: row.Status as Conversation["status"],
    lastMessageAtUtc: row.LastMessageAtUtc,
    lastInboundAtUtc: row.LastInboundAtUtc,
    lastOutboundAtUtc: row.LastOutboundAtUtc,
    lastReadAtUtc: row.LastReadAtUtc ?? null,
    isArchived: Boolean(row.IsArchived),
    isPinned: Boolean(row.IsPinned),
    createdAtUtc: row.CreatedAtUtc,
    updatedAtUtc: row.UpdatedAtUtc,
  };
}

function mapMessage(row: MessageRow): Message {
  return {
    messageId: normalizeUuid(row.MessageID),
    businessId: normalizeUuid(row.BusinessID),
    conversationId: normalizeUuid(row.ConversationID),
    channelConnectionId: normalizeUuid(row.ChannelConnectionID),
    contactId: normalizeUuid(row.ContactID),
    direction: row.Direction as MessageDirection,
    provider: row.Provider,
    providerMessageId: row.ProviderMessageID,
    contentType: row.ContentType as MessageContentType,
    textContent: row.TextContent,
    origin: (row.Origin as MessageOrigin | null) ?? (row.Direction === "INBOUND" ? "CUSTOMER" : "UNKNOWN"),
    actorUserId: row.ActorUserID ? normalizeUuid(row.ActorUserID) : null,
    actorName: row.ActorName ?? null,
    mediaMimeType: row.MediaMimeType ?? null,
    mediaFileName: row.MediaFileName ?? null,
    mediaSizeBytes: row.MediaSizeBytes != null ? Number(row.MediaSizeBytes) : null,
    mediaAvailable: Boolean(row.MediaStorageKey),
    quotedProviderMessageId: row.QuotedProviderMessageID ?? null,
    isHistorical: Boolean(row.IsHistorical),
    ...(row.Direction === "OUTBOUND" && !row.IsHistorical && row.OutboundDeliveredAtUtc ? {deliveryEvidence:"DELIVERED" as const, outboundDeliveredAtUtc:row.OutboundDeliveredAtUtc} : {}),
    providerTimestampUtc: row.ProviderTimestampUtc,
    receivedAtUtc: row.ReceivedAtUtc,
    createdAtUtc: row.CreatedAtUtc,
  };
}

function db(trx?: TransactionClient) {
  return {
    query: trx ? trx.query.bind(trx) : query,
  };
}

/**
 * Resolve WHATSAPP/BAILEYS ChannelConnection by trusted ExternalAccountKey.
 * Never accepts BusinessID from the runtime.
 */
export async function resolveChannelByExternalAccountKey(
  accountKey: string,
): Promise<ChannelConnection | null> {
  const result = await query<ChannelRow>(
    `SELECT ChannelConnectionID, BusinessID, LocationID, Channel, Provider,
            ExternalAccountKey, DisplayName, MaskedPhone, Status, IsActive,
            ISNULL(RuntimeEngine, N'BAILEYS_V6') AS RuntimeEngine,
            WhatsAppHistoryImportEnabled,
            (SELECT rr.ResetAtUtc FROM dbo.TblWhatsAppWorkspaceReset rr WHERE rr.BusinessID=TblChannelConnection.BusinessID) AS WhatsAppResetAtUtc,
            CreatedAtUtc, UpdatedAtUtc
     FROM TblChannelConnection
     WHERE Channel = N'WHATSAPP'
       AND Provider = N'BAILEYS'
       AND ExternalAccountKey = @accountKey`,
    [{ name: "accountKey", type: sql.NVarChar(256), value: accountKey }],
  );
  const row = result.recordset[0];
  return row ? mapChannel(row) : null;
}

export async function findMessageByProviderId(
  params: {
    channelConnectionId: string;
    providerMessageId: string;
  },
  trx?: TransactionClient,
): Promise<Message | null> {
  const result = await db(trx).query<MessageRow>(
    `SELECT MessageID, BusinessID, ConversationID, ChannelConnectionID, ContactID,
            Direction, Provider, ProviderMessageID, ContentType, TextContent,
            Origin, ActorUserID, ActorName,
            ProviderTimestampUtc, ReceivedAtUtc, CreatedAtUtc
     FROM TblMessage
     WHERE ChannelConnectionID = @channelConnectionId
       AND ProviderMessageID = @providerMessageId`,
    [
      {
        name: "channelConnectionId",
        type: sql.UniqueIdentifier,
        value: params.channelConnectionId,
      },
      {
        name: "providerMessageId",
        type: sql.NVarChar(256),
        value: params.providerMessageId,
      },
    ],
  );
  const row = result.recordset[0];
  return row ? mapMessage(row) : null;
}

export async function upsertContact(
  params: {
    businessId: string;
    channelConnectionId: string;
    externalContactKey: string;
    phoneNormalized: string | null;
  },
  trx: TransactionClient,
): Promise<Contact> {
  // Prefer durable phone identity when available (bare digits / JID / +prefix).
  if (params.phoneNormalized) {
    const byPhone = await trx.query<ContactRow>(
      `SELECT ContactID, BusinessID, ChannelConnectionID, ExternalContactKey,
              DisplayName, PhoneNormalized, CreatedAtUtc, UpdatedAtUtc
       FROM TblContact
       WHERE BusinessID = @businessId
         AND ChannelConnectionID = @channelConnectionId
         AND PhoneNormalized = @phoneNormalized`,
      [
        {
          name: "businessId",
          type: sql.UniqueIdentifier,
          value: params.businessId,
        },
        {
          name: "channelConnectionId",
          type: sql.UniqueIdentifier,
          value: params.channelConnectionId,
        },
        {
          name: "phoneNormalized",
          type: sql.NVarChar(32),
          value: params.phoneNormalized,
        },
      ],
    );
    if (byPhone.recordset[0]) {
      const row = byPhone.recordset[0];
      // Normalize stored ExternalContactKey to canonical digits when known.
      if (row.ExternalContactKey !== params.externalContactKey) {
        await trx.execute(
          `UPDATE TblContact
           SET ExternalContactKey = @externalContactKey,
               UpdatedAtUtc = SYSUTCDATETIME()
           WHERE BusinessID = @businessId AND ContactID = @contactId
             AND NOT EXISTS (
               SELECT 1 FROM TblContact AS other
               WHERE other.BusinessID = @businessId
                 AND other.ChannelConnectionID = @channelConnectionId
                 AND other.ExternalContactKey = @externalContactKey
                 AND other.ContactID <> @contactId
             )`,
          [
            {
              name: "externalContactKey",
              type: sql.NVarChar(256),
              value: params.externalContactKey,
            },
            {
              name: "businessId",
              type: sql.UniqueIdentifier,
              value: params.businessId,
            },
            {
              name: "channelConnectionId",
              type: sql.UniqueIdentifier,
              value: params.channelConnectionId,
            },
            {
              name: "contactId",
              type: sql.UniqueIdentifier,
              value: row.ContactID,
            },
          ],
        );
        return {
          ...mapContact(row),
          externalContactKey: params.externalContactKey,
          phoneNormalized: params.phoneNormalized,
          updatedAtUtc: new Date(),
        };
      }
      return mapContact(row);
    }
  }

  const existing = await trx.query<ContactRow>(
    `SELECT ContactID, BusinessID, ChannelConnectionID, ExternalContactKey,
            DisplayName, PhoneNormalized, CreatedAtUtc, UpdatedAtUtc
     FROM TblContact
     WHERE BusinessID = @businessId
       AND ChannelConnectionID = @channelConnectionId
       AND ExternalContactKey = @externalContactKey`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      {
        name: "channelConnectionId",
        type: sql.UniqueIdentifier,
        value: params.channelConnectionId,
      },
      {
        name: "externalContactKey",
        type: sql.NVarChar(256),
        value: params.externalContactKey,
      },
    ],
  );

  if (existing.recordset[0]) {
    const row = existing.recordset[0];
    if (params.phoneNormalized && !row.PhoneNormalized) {
      try {
        await trx.execute(
          `UPDATE TblContact
           SET PhoneNormalized = @phoneNormalized,
               UpdatedAtUtc = SYSUTCDATETIME()
           WHERE BusinessID = @businessId AND ContactID = @contactId`,
          [
            {
              name: "phoneNormalized",
              type: sql.NVarChar(32),
              value: params.phoneNormalized,
            },
            {
              name: "businessId",
              type: sql.UniqueIdentifier,
              value: params.businessId,
            },
            {
              name: "contactId",
              type: sql.UniqueIdentifier,
              value: row.ContactID,
            },
          ],
        );
      } catch (error) {
        if (!isUniqueViolationError(error)) throw error;
        // Another contact already owns this phone — reuse that one.
        const winner = await trx.query<ContactRow>(
          `SELECT ContactID, BusinessID, ChannelConnectionID, ExternalContactKey,
                  DisplayName, PhoneNormalized, CreatedAtUtc, UpdatedAtUtc
           FROM TblContact
           WHERE BusinessID = @businessId
             AND ChannelConnectionID = @channelConnectionId
             AND PhoneNormalized = @phoneNormalized`,
          [
            {
              name: "businessId",
              type: sql.UniqueIdentifier,
              value: params.businessId,
            },
            {
              name: "channelConnectionId",
              type: sql.UniqueIdentifier,
              value: params.channelConnectionId,
            },
            {
              name: "phoneNormalized",
              type: sql.NVarChar(32),
              value: params.phoneNormalized,
            },
          ],
        );
        const winnerRow = winner.recordset[0];
        if (!winnerRow) throw error;
        return mapContact(winnerRow);
      }
      return {
        ...mapContact(row),
        phoneNormalized: params.phoneNormalized,
        updatedAtUtc: new Date(),
      };
    }
    return mapContact(row);
  }

  const contactId = randomUUID();
  try {
    await trx.execute(
      `INSERT INTO TblContact (
         ContactID, BusinessID, ChannelConnectionID, ExternalContactKey,
         DisplayName, PhoneNormalized, CreatedAtUtc, UpdatedAtUtc
       ) VALUES (
         @contactId, @businessId, @channelConnectionId, @externalContactKey,
         NULL, @phoneNormalized, SYSUTCDATETIME(), SYSUTCDATETIME()
       )`,
      [
        {
          name: "contactId",
          type: sql.UniqueIdentifier,
          value: contactId,
        },
        {
          name: "businessId",
          type: sql.UniqueIdentifier,
          value: params.businessId,
        },
        {
          name: "channelConnectionId",
          type: sql.UniqueIdentifier,
          value: params.channelConnectionId,
        },
        {
          name: "externalContactKey",
          type: sql.NVarChar(256),
          value: params.externalContactKey,
        },
        {
          name: "phoneNormalized",
          type: sql.NVarChar(32),
          value: params.phoneNormalized,
        },
      ],
    );
  } catch (error) {
    if (!isUniqueViolationError(error)) throw error;
    // Race: re-query by phone first (canonical), then by external key.
    if (params.phoneNormalized) {
      const byPhone = await trx.query<ContactRow>(
        `SELECT ContactID, BusinessID, ChannelConnectionID, ExternalContactKey,
                DisplayName, PhoneNormalized, CreatedAtUtc, UpdatedAtUtc
         FROM TblContact
         WHERE BusinessID = @businessId
           AND ChannelConnectionID = @channelConnectionId
           AND PhoneNormalized = @phoneNormalized`,
        [
          {
            name: "businessId",
            type: sql.UniqueIdentifier,
            value: params.businessId,
          },
          {
            name: "channelConnectionId",
            type: sql.UniqueIdentifier,
            value: params.channelConnectionId,
          },
          {
            name: "phoneNormalized",
            type: sql.NVarChar(32),
            value: params.phoneNormalized,
          },
        ],
      );
      if (byPhone.recordset[0]) return mapContact(byPhone.recordset[0]);
    }
    const raced = await trx.query<ContactRow>(
      `SELECT ContactID, BusinessID, ChannelConnectionID, ExternalContactKey,
              DisplayName, PhoneNormalized, CreatedAtUtc, UpdatedAtUtc
       FROM TblContact
       WHERE BusinessID = @businessId
         AND ChannelConnectionID = @channelConnectionId
         AND ExternalContactKey = @externalContactKey`,
      [
        {
          name: "businessId",
          type: sql.UniqueIdentifier,
          value: params.businessId,
        },
        {
          name: "channelConnectionId",
          type: sql.UniqueIdentifier,
          value: params.channelConnectionId,
        },
        {
          name: "externalContactKey",
          type: sql.NVarChar(256),
          value: params.externalContactKey,
        },
      ],
    );
    const row = raced.recordset[0];
    if (!row) throw error;
    return mapContact(row);
  }

  const inserted = await trx.query<ContactRow>(
    `SELECT ContactID, BusinessID, ChannelConnectionID, ExternalContactKey,
            DisplayName, PhoneNormalized, CreatedAtUtc, UpdatedAtUtc
     FROM TblContact
     WHERE BusinessID = @businessId AND ContactID = @contactId`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      {
        name: "contactId",
        type: sql.UniqueIdentifier,
        value: contactId,
      },
    ],
  );
  return mapContact(inserted.recordset[0]!);
}

export async function upsertOpenConversation(
  params: {
    businessId: string;
    channelConnectionId: string;
    contactId: string;
  },
  trx: TransactionClient,
): Promise<Conversation> {
  const existing = await trx.query<ConversationRow>(
    `SELECT ConversationID, BusinessID, ChannelConnectionID, ContactID, Status,
            LastMessageAtUtc, LastInboundAtUtc, LastOutboundAtUtc, LastReadAtUtc,
            CreatedAtUtc, UpdatedAtUtc
     FROM TblConversation
     WHERE BusinessID = @businessId
       AND ChannelConnectionID = @channelConnectionId
       AND ContactID = @contactId`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      {
        name: "channelConnectionId",
        type: sql.UniqueIdentifier,
        value: params.channelConnectionId,
      },
      {
        name: "contactId",
        type: sql.UniqueIdentifier,
        value: params.contactId,
      },
    ],
  );

  if (existing.recordset[0]) {
    const row = existing.recordset[0];
    if (row.Status !== "OPEN") {
      await trx.execute(
        `UPDATE TblConversation
         SET Status = N'OPEN', UpdatedAtUtc = SYSUTCDATETIME()
         WHERE BusinessID = @businessId AND ConversationID = @conversationId`,
        [
          {
            name: "businessId",
            type: sql.UniqueIdentifier,
            value: params.businessId,
          },
          {
            name: "conversationId",
            type: sql.UniqueIdentifier,
            value: row.ConversationID,
          },
        ],
      );
      return { ...mapConversation(row), status: "OPEN", updatedAtUtc: new Date() };
    }
    return mapConversation(row);
  }

  const conversationId = randomUUID();
  try {
    await trx.execute(
      `INSERT INTO TblConversation (
         ConversationID, BusinessID, ChannelConnectionID, ContactID, Status,
         LastMessageAtUtc, LastInboundAtUtc, LastOutboundAtUtc,
         CreatedAtUtc, UpdatedAtUtc
       ) VALUES (
         @conversationId, @businessId, @channelConnectionId, @contactId, N'OPEN',
         NULL, NULL, NULL, SYSUTCDATETIME(), SYSUTCDATETIME()
       )`,
      [
        {
          name: "conversationId",
          type: sql.UniqueIdentifier,
          value: conversationId,
        },
        {
          name: "businessId",
          type: sql.UniqueIdentifier,
          value: params.businessId,
        },
        {
          name: "channelConnectionId",
          type: sql.UniqueIdentifier,
          value: params.channelConnectionId,
        },
        {
          name: "contactId",
          type: sql.UniqueIdentifier,
          value: params.contactId,
        },
      ],
    );
  } catch (error) {
    if (!isUniqueViolationError(error)) throw error;
    const raced = await trx.query<ConversationRow>(
      `SELECT ConversationID, BusinessID, ChannelConnectionID, ContactID, Status,
              LastMessageAtUtc, LastInboundAtUtc, LastOutboundAtUtc,
              CreatedAtUtc, UpdatedAtUtc
       FROM TblConversation
       WHERE BusinessID = @businessId
         AND ChannelConnectionID = @channelConnectionId
         AND ContactID = @contactId`,
      [
        {
          name: "businessId",
          type: sql.UniqueIdentifier,
          value: params.businessId,
        },
        {
          name: "channelConnectionId",
          type: sql.UniqueIdentifier,
          value: params.channelConnectionId,
        },
        {
          name: "contactId",
          type: sql.UniqueIdentifier,
          value: params.contactId,
        },
      ],
    );
    const row = raced.recordset[0];
    if (!row) throw error;
    return mapConversation(row);
  }

  const inserted = await trx.query<ConversationRow>(
    `SELECT ConversationID, BusinessID, ChannelConnectionID, ContactID, Status,
            LastMessageAtUtc, LastInboundAtUtc, LastOutboundAtUtc,
            CreatedAtUtc, UpdatedAtUtc
     FROM TblConversation
     WHERE BusinessID = @businessId AND ConversationID = @conversationId`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      {
        name: "conversationId",
        type: sql.UniqueIdentifier,
        value: conversationId,
      },
    ],
  );
  return mapConversation(inserted.recordset[0]!);
}

export type InsertMessageParams = {
  businessId: string;
  conversationId: string;
  channelConnectionId: string;
  contactId: string;
  direction: MessageDirection;
  provider: string;
  providerMessageId: string;
  contentType: MessageContentType;
  textContent: string | null;
  origin?: MessageOrigin;
  actorUserId?: string | null;
  actorName?: string | null;
  providerTimestampUtc: Date | null;
  receivedAtUtc: Date;
};

export async function insertMessageIdempotent(
  params: InsertMessageParams,
  trx: TransactionClient,
): Promise<{ message: Message; inserted: boolean }> {
  const existing = await findMessageByProviderId(
    {
      channelConnectionId: params.channelConnectionId,
      providerMessageId: params.providerMessageId,
    },
    trx,
  );
  if (existing) {
    return { message: existing, inserted: false };
  }

  const messageId = randomUUID();
  try {
    await trx.execute(
      `INSERT INTO TblMessage (
         MessageID, BusinessID, ConversationID, ChannelConnectionID, ContactID,
         Direction, Provider, ProviderMessageID, ContentType, TextContent,
         Origin, ActorUserID, ActorName,
         ProviderTimestampUtc, ReceivedAtUtc, CreatedAtUtc
       ) VALUES (
         @messageId, @businessId, @conversationId, @channelConnectionId, @contactId,
         @direction, @provider, @providerMessageId, @contentType, @textContent,
         @origin, @actorUserId, @actorName,
         @providerTimestampUtc, @receivedAtUtc, SYSUTCDATETIME()
       )`,
      [
        {
          name: "messageId",
          type: sql.UniqueIdentifier,
          value: messageId,
        },
        {
          name: "businessId",
          type: sql.UniqueIdentifier,
          value: params.businessId,
        },
        {
          name: "conversationId",
          type: sql.UniqueIdentifier,
          value: params.conversationId,
        },
        {
          name: "channelConnectionId",
          type: sql.UniqueIdentifier,
          value: params.channelConnectionId,
        },
        {
          name: "contactId",
          type: sql.UniqueIdentifier,
          value: params.contactId,
        },
        {
          name: "direction",
          type: sql.NVarChar(16),
          value: params.direction,
        },
        {
          name: "provider",
          type: sql.NVarChar(32),
          value: params.provider,
        },
        {
          name: "providerMessageId",
          type: sql.NVarChar(256),
          value: params.providerMessageId,
        },
        {
          name: "contentType",
          type: sql.NVarChar(32),
          value: params.contentType,
        },
        {
          name: "textContent",
          type: sql.NVarChar(sql.MAX),
          value: params.textContent,
        },
        {
          name: "origin",
          type: sql.NVarChar(16),
          value: params.origin ?? (params.direction === "INBOUND" ? "CUSTOMER" : "UNKNOWN"),
        },
        {
          name: "actorUserId",
          type: sql.UniqueIdentifier,
          value: params.actorUserId ?? null,
        },
        {
          name: "actorName",
          type: sql.NVarChar(200),
          value: params.actorName ?? null,
        },
        {
          name: "providerTimestampUtc",
          type: sql.DateTime2,
          value: params.providerTimestampUtc,
        },
        {
          name: "receivedAtUtc",
          type: sql.DateTime2,
          value: params.receivedAtUtc,
        },
      ],
    );
  } catch (error) {
    if (!isUniqueViolationError(error)) throw error;
    const raced = await findMessageByProviderId(
      {
        channelConnectionId: params.channelConnectionId,
        providerMessageId: params.providerMessageId,
      },
      trx,
    );
    if (!raced) throw error;
    return { message: raced, inserted: false };
  }

  return {
    message: {
      messageId,
      businessId: params.businessId,
      conversationId: params.conversationId,
      channelConnectionId: params.channelConnectionId,
      contactId: params.contactId,
      direction: params.direction,
      provider: params.provider,
      providerMessageId: params.providerMessageId,
      contentType: params.contentType,
      textContent: params.textContent,
      origin: params.origin ?? (params.direction === "INBOUND" ? "CUSTOMER" : "UNKNOWN"),
      actorUserId: params.actorUserId ?? null,
      actorName: params.actorName ?? null,
      providerTimestampUtc: params.providerTimestampUtc,
      receivedAtUtc: params.receivedAtUtc,
      createdAtUtc: new Date(),
    },
    inserted: true,
  };
}

export async function touchConversationInbound(
  params: {
    businessId: string;
    conversationId: string;
    at: Date;
  },
  trx: TransactionClient,
): Promise<void> {
  await trx.execute(
    `UPDATE TblConversation
     SET LastMessageAtUtc = @at,
         LastInboundAtUtc = @at,
         Status = N'OPEN',
         UpdatedAtUtc = SYSUTCDATETIME()
     WHERE BusinessID = @businessId AND ConversationID = @conversationId`,
    [
      { name: "at", type: sql.DateTime2, value: params.at },
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      {
        name: "conversationId",
        type: sql.UniqueIdentifier,
        value: params.conversationId,
      },
    ],
  );
}

export async function touchConversationOutbound(
  params: {
    businessId: string;
    conversationId: string;
    at: Date;
  },
  trx?: TransactionClient,
): Promise<void> {
  const run = trx
    ? trx.execute.bind(trx)
    : async (text: string, inputs: Parameters<typeof query>[1] = []) => {
        const result = await query(text, inputs);
        return result.rowsAffected.reduce((s, n) => s + n, 0);
      };

  await run(
    `UPDATE TblConversation
     SET LastMessageAtUtc = @at,
         LastOutboundAtUtc = @at,
         Status = N'OPEN',
         UpdatedAtUtc = SYSUTCDATETIME()
     WHERE BusinessID = @businessId AND ConversationID = @conversationId`,
    [
      { name: "at", type: sql.DateTime2, value: params.at },
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      {
        name: "conversationId",
        type: sql.UniqueIdentifier,
        value: params.conversationId,
      },
    ],
  );
}

export async function getContactForBusiness(params: {
  businessId: string;
  contactId: string;
}): Promise<Contact | null> {
  const result = await query<ContactRow>(
    `SELECT ContactID, BusinessID, ChannelConnectionID, ExternalContactKey,
            DisplayName, PhoneNormalized, CreatedAtUtc, UpdatedAtUtc
     FROM TblContact
     WHERE BusinessID = @businessId AND ContactID = @contactId`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      {
        name: "contactId",
        type: sql.UniqueIdentifier,
        value: params.contactId,
      },
    ],
  );
  const row = result.recordset[0];
  return row ? mapContact(row) : null;
}

export async function getMessageForBusiness(params: {
  businessId: string;
  messageId: string;
}): Promise<Message | null> {
  const result = await query<MessageRow>(
    `SELECT MessageID, BusinessID, ConversationID, ChannelConnectionID, ContactID,
            Direction, Provider, ProviderMessageID, ContentType, TextContent,
            Origin, ActorUserID, ActorName,
            ProviderTimestampUtc, ReceivedAtUtc, CreatedAtUtc
     FROM TblMessage
     WHERE BusinessID = @businessId AND MessageID = @messageId AND EXISTS (SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm WHERE cm.BusinessID=TblMessage.BusinessID AND cm.MessageID=TblMessage.MessageID) AND EXISTS (SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv WHERE pv.BusinessID=TblMessage.BusinessID AND pv.ConversationID=TblMessage.ConversationID)`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      {
        name: "messageId",
        type: sql.UniqueIdentifier,
        value: params.messageId,
      },
    ],
  );
  const row = result.recordset[0];
  return row ? mapMessage(row) : null;
}

export async function listRecentTextMessages(params: {
  businessId: string;
  conversationId: string;
  limit?: number;
}): Promise<Message[]> {
  const limit = Math.min(Math.max(params.limit ?? 16, 1), 40);
  const result = await query<MessageRow>(
    `SELECT * FROM (
       SELECT TOP (@limit)
          MessageID, BusinessID, ConversationID, ChannelConnectionID, ContactID,
          Direction, Provider, ProviderMessageID, ContentType, TextContent,
          Origin, ActorUserID, ActorName,
          ProviderTimestampUtc, ReceivedAtUtc, CreatedAtUtc
       FROM TblMessage
       WHERE BusinessID = @businessId
         AND ConversationID = @conversationId
         AND ContentType = N'TEXT'
         AND EXISTS (SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm WHERE cm.BusinessID=TblMessage.BusinessID AND cm.MessageID=TblMessage.MessageID)
         AND EXISTS (SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv WHERE pv.BusinessID=TblMessage.BusinessID AND pv.ConversationID=TblMessage.ConversationID)
       ORDER BY ISNULL(ProviderTimestampUtc, CreatedAtUtc) DESC, CreatedAtUtc DESC, MessageID DESC
     ) AS recent
     ORDER BY ISNULL(ProviderTimestampUtc, CreatedAtUtc) ASC, CreatedAtUtc ASC, MessageID ASC`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      {
        name: "conversationId",
        type: sql.UniqueIdentifier,
        value: params.conversationId,
      },
      { name: "limit", type: sql.Int, value: limit },
    ],
  );
  return result.recordset.map(mapMessage);
}

export async function insertUsageEventInTrx(
  params: {
    businessId: string;
    eventType: string;
    quantity: number;
    occurredAtUtc?: Date;
    metadata?: Record<string, unknown> | null;
  },
  trx: TransactionClient,
): Promise<void> {
  const usageEventId = randomUUID();
  const occurredAtUtc = params.occurredAtUtc ?? new Date();
  const metadataJson = params.metadata
    ? JSON.stringify(params.metadata)
    : null;

  await trx.execute(
    `INSERT INTO TblUsageEvent (
       UsageEventID, BusinessID, EventType, Quantity, OccurredAtUtc, MetadataJson
     ) VALUES (
       @usageEventId, @businessId, @eventType, @quantity, @occurredAtUtc, @metadataJson
     )`,
    [
      {
        name: "usageEventId",
        type: sql.UniqueIdentifier,
        value: usageEventId,
      },
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      { name: "eventType", type: sql.NVarChar(64), value: params.eventType },
      { name: "quantity", type: sql.Int, value: params.quantity },
      { name: "occurredAtUtc", type: sql.DateTime2, value: occurredAtUtc },
      {
        name: "metadataJson",
        type: sql.NVarChar(sql.MAX),
        value: metadataJson,
      },
    ],
  );
}

export type ConversationFilter = "ALL" | "UNREAD" | "HUMAN" | "FOLLOW_UP" | "REVIEW" | "AUTO" | "ARCHIVED" | "PINNED";

export type ConversationPageCursor = {
  at: Date;
  conversationId: string;
};

export async function countConversationsForBusiness(params: {
  businessId: string;
}): Promise<{ total: number; unread: number }> {
  const result = await query<{ TotalCount: number; UnreadCount: number }>(
    `SELECT COUNT(1) AS TotalCount,
            COUNT(CASE WHEN LastInboundAtUtc IS NOT NULL
              AND (LastReadAtUtc IS NULL OR LastInboundAtUtc > LastReadAtUtc)
              THEN 1 END) AS UnreadCount
       FROM dbo.TblConversation
       WHERE BusinessID = @businessId AND IsArchived=0 AND EXISTS (SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv WHERE pv.BusinessID=TblConversation.BusinessID AND pv.ConversationID=TblConversation.ConversationID)`,
    [{ name: "businessId", type: sql.UniqueIdentifier, value: params.businessId }],
  );
  return {
    total: Number(result.recordset[0]?.TotalCount ?? 0),
    unread: Number(result.recordset[0]?.UnreadCount ?? 0),
  };
}

/**
 * Calendar-day (UTC) activity for the dashboard summary.
 * `interventionsToday` is null when escalation storage is unavailable.
 */
export async function getDashboardDailyActivity(params: {
  businessId: string;
}): Promise<{
  conversationsToday: number;
  interventionsToday: number | null;
} | null> {
  const args = [
    { name: "businessId", type: sql.UniqueIdentifier, value: params.businessId },
  ];
  const conversations = await query<{ ConversationsToday: number }>(
    `SELECT COUNT(1) AS ConversationsToday
       FROM dbo.TblConversation c
      WHERE c.BusinessID = @businessId
        AND c.IsArchived = 0
        AND EXISTS (SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv WHERE pv.BusinessID=c.BusinessID AND pv.ConversationID=c.ConversationID)
        AND ISNULL(c.LastMessageAtUtc, c.CreatedAtUtc) >= CAST(SYSUTCDATETIME() AS date)`,
    args,
  );
  const conversationsToday = Number(
    conversations.recordset[0]?.ConversationsToday ?? 0,
  );

  try {
    const interventions = await query<{ InterventionsToday: number }>(
      `SELECT COUNT(1) AS InterventionsToday
         FROM dbo.TblHumanEscalation e
        WHERE e.BusinessID = @businessId
          AND e.CreatedAtUtc >= CAST(SYSUTCDATETIME() AS date)`,
      args,
    );
    return {
      conversationsToday,
      interventionsToday: Number(
        interventions.recordset[0]?.InterventionsToday ?? 0,
      ),
    };
  } catch (error) {
    if (!isMissingObjectError(error)) throw error;
    return {
      conversationsToday,
      interventionsToday: null,
    };
  }
}

// Shared joins and predicates for the paginated review queue and its global count.
// Match conversationStatus / deriveAiReplyHealth precedence. No writes.
const INBOX_HEALTH_JOINS = `     LEFT JOIN TblConversationAiState ai
       ON ai.BusinessID = c.BusinessID AND ai.ConversationID = c.ConversationID
     LEFT JOIN TblChannelAiSetting s
       ON s.BusinessID = c.BusinessID
      AND s.ChannelConnectionID = c.ChannelConnectionID
     OUTER APPLY (
       SELECT TOP 1 m.MessageID, m.ContentType, m.ReceivedAtUtc, m.CreatedAtUtc
       FROM TblMessage m
       WHERE m.BusinessID = c.BusinessID
         AND m.ConversationID = c.ConversationID
         AND m.Direction = N'INBOUND' AND m.IsHistorical=0 AND EXISTS (SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm WHERE cm.BusinessID=m.BusinessID AND cm.MessageID=m.MessageID)
       ORDER BY m.CreatedAtUtc DESC
     ) li
     OUTER APPLY (
       SELECT TOP 1 j.Status, j.LastErrorCode, j.NotBeforeUtc
       FROM TblAiReplyJob j
       WHERE j.BusinessID = c.BusinessID
         AND j.ConversationID = c.ConversationID
         AND j.TriggerMessageID = li.MessageID
       ORDER BY j.CreatedAtUtc DESC
     ) lj`;
const INBOX_ANSWERED_SQL = `li.MessageID IS NOT NULL AND EXISTS (
          SELECT 1
          FROM TblMessage mo
          WHERE mo.BusinessID = c.BusinessID
            AND mo.ConversationID = c.ConversationID
            AND mo.Direction = N'OUTBOUND' AND mo.IsHistorical=0 AND EXISTS (SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm WHERE cm.BusinessID=mo.BusinessID AND cm.MessageID=mo.MessageID)
            AND mo.CreatedAtUtc >= li.CreatedAtUtc
            AND (mo.TextContent IS NULL OR mo.TextContent<>@otpMarker)
        )`;
const INBOX_OPEN_CASE = `EXISTS (SELECT 1 FROM dbo.TblHumanEscalation e
  WHERE e.BusinessID=c.BusinessID AND e.ConversationID=c.ConversationID AND ${OPEN_ESCALATION_SQL})`;
const INBOX_PHASE = `(SELECT TOP 1 e.FollowUpPhase FROM dbo.TblHumanEscalation e
  WHERE e.BusinessID=c.BusinessID AND e.ConversationID=c.ConversationID AND ${OPEN_ESCALATION_SQL}
  ORDER BY e.CreatedAtUtc DESC)`;
const INBOX_REVIEW_SQL = `(
  -- A new human-owned inbound takes precedence over the case phase.
  (ai.Mode=N'HUMAN_PAUSED' AND c.LastInboundAtUtc>COALESCE(ai.LastHumanReplyAtUtc,'19000101')
    AND c.LastInboundAtUtc>COALESCE(ai.PausedAtUtc,'19000101')
    AND c.LastInboundAtUtc>COALESCE((SELECT MAX(e.LastHumanReplyAtUtc) FROM dbo.TblHumanEscalation e
      WHERE e.BusinessID=c.BusinessID AND e.ConversationID=c.ConversationID AND ${OPEN_ESCALATION_SQL}), '19000101')
    AND (c.IsArchived=0 OR ${INBOX_OPEN_CASE}))
  OR (${INBOX_OPEN_CASE} AND COALESCE(${INBOX_PHASE},N'NEEDS_ATTENTION') NOT IN(N'IN_PROGRESS',N'WAITING_CUSTOMER'))
  OR (c.IsArchived=0 AND NOT ${INBOX_OPEN_CASE} AND (
    ai.Mode=N'SAFETY_PAUSED'
    OR ((ai.Mode=N'AUTO' OR ai.Mode IS NULL)
      AND s.AutoReplyEnabled=1 AND s.EnabledAtUtc IS NOT NULL
      AND li.ReceivedAtUtc>=s.EnabledAtUtc
      AND li.ReceivedAtUtc>=DATEADD(millisecond,-${AI_REPLY_HEALTH_WINDOW_MS},@reviewNow)
      AND NOT (${INBOX_ANSWERED_SQL})
      AND (lj.Status IS NULL
        OR (lj.Status IN(N'FAILED',N'SKIPPED') AND UPPER(COALESCE(lj.LastErrorCode,N'')) NOT IN(N'AI_DISABLED',N'AI_DISABLED_BEFORE_SEND'))
        OR (lj.Status IN(N'PENDING',N'PROCESSING')
          AND li.ReceivedAtUtc<DATEADD(millisecond,-${AI_REPLY_STALL_MS},@reviewNow)
          AND (lj.NotBeforeUtc IS NULL OR lj.NotBeforeUtc<DATEADD(millisecond,-${AI_REPLY_STALL_MS},@reviewNow)))))
  ))
)`;
export async function countReviewConversationsForBusiness(params: {businessId:string; now?:Date}): Promise<number> {
  const result = await query<{ReviewCount:number}>(`
    SELECT COUNT(1) AS ReviewCount FROM dbo.TblConversation c
    ${INBOX_HEALTH_JOINS}
    WHERE c.BusinessID = @businessId
      AND EXISTS (SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv WHERE pv.BusinessID=c.BusinessID AND pv.ConversationID=c.ConversationID)
      AND ${INBOX_REVIEW_SQL}`, [
      {name:"businessId",type:sql.UniqueIdentifier,value:params.businessId},
      {name:"reviewNow",type:sql.DateTime2,value:params.now ?? new Date()},
      {name:"otpMarker",type:sql.NVarChar(200),value:OTP_INBOX_MARKER},
    ]);
  return Number(result.recordset[0]?.ReviewCount ?? 0);
}

export async function listConversationsForBusiness(params: {
  businessId: string;
  limit?: number;
  before?: ConversationPageCursor | null;
  search?: string;
  filter?: ConversationFilter;
  conversationId?: string;
}): Promise<ConversationListItem[]> {
  const limit = Math.min(Math.max(params.limit ?? 50, 1), 500);
  const before = params.before ?? null;
  const search = params.search?.trim().slice(0, 96) ?? "";
  const filter = params.filter ?? "ALL";
  const now = new Date();
  const filterSql = filter === "REVIEW" ? `AND ${INBOX_REVIEW_SQL}`
    : filter === "ARCHIVED" ? "AND c.IsArchived=1"
    : filter === "PINNED" ? "AND c.IsPinned=1 AND c.IsArchived=0"
    : filter === "UNREAD"
    ? "AND c.LastInboundAtUtc IS NOT NULL AND (c.LastReadAtUtc IS NULL OR c.LastInboundAtUtc > c.LastReadAtUtc)"
    : filter === "HUMAN"
      ? "AND ai.Mode IN (N'HUMAN_PAUSED', N'SAFETY_PAUSED')"
      : filter === "FOLLOW_UP"
        ? `AND EXISTS (SELECT 1 FROM dbo.TblHumanEscalation e
            WHERE e.BusinessID = c.BusinessID AND e.ConversationID = c.ConversationID
            AND ${OPEN_ESCALATION_SQL})`
      : filter === "AUTO"
        ? "AND (ai.Mode = N'AUTO' OR ai.Mode IS NULL)"
        : "";
  // Open cases remain visible even if a chat has been archived.
  const visibleSql = params.conversationId || filter === "ARCHIVED" || filter === "FOLLOW_UP" || filter === "REVIEW" ? "" : "AND c.IsArchived=0";
  // Resolve the anchor's full DATETIME2 precision on SQL Server. JavaScript
  // Date JSON loses sub-millisecond precision and can otherwise skip chats.
  const cursorSql = before
    ? `AND (
         ISNULL(c.LastMessageAtUtc, c.CreatedAtUtc) < (
           SELECT ISNULL(anchor.LastMessageAtUtc, anchor.CreatedAtUtc)
           FROM dbo.TblConversation anchor
           WHERE anchor.BusinessID = @businessId AND anchor.ConversationID = @beforeId
         )
         OR (
           ISNULL(c.LastMessageAtUtc, c.CreatedAtUtc) = (
             SELECT ISNULL(anchor.LastMessageAtUtc, anchor.CreatedAtUtc)
             FROM dbo.TblConversation anchor
             WHERE anchor.BusinessID = @businessId AND anchor.ConversationID = @beforeId
           )
           AND c.ConversationID < @beforeId
         )
       )`
    : "";
  const searchSql = search
    ? `AND (
         CHARINDEX(@search, COALESCE(ct.DisplayName, N'')) > 0
         OR CHARINDEX(@search, COALESCE(ct.PhoneNormalized, N'')) > 0
         OR CHARINDEX(@search, COALESCE(ct.ExternalContactKey, N'')) > 0
       )`
    : "";
  const result = await query<ConversationListRow>(
    `SELECT TOP (@limit)
        c.ConversationID, c.BusinessID, c.ChannelConnectionID, c.ContactID, c.Status,
        c.LastMessageAtUtc, c.LastInboundAtUtc, c.LastOutboundAtUtc, c.LastReadAtUtc,
        c.IsArchived, c.IsPinned,
        c.CreatedAtUtc, c.UpdatedAtUtc,
        ct.ExternalContactKey AS ContactExternalKey,
        ct.DisplayName AS ContactDisplayName,
        ct.PhoneNormalized AS ContactPhoneNormalized,
        (
          SELECT TOP 1 m.TextContent
          FROM TblMessage m
          WHERE m.BusinessID = c.BusinessID AND m.ConversationID = c.ConversationID AND EXISTS (SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm WHERE cm.BusinessID=m.BusinessID AND cm.MessageID=m.MessageID)
          ORDER BY ISNULL(m.ProviderTimestampUtc, m.CreatedAtUtc) DESC, m.CreatedAtUtc DESC
        ) AS LastMessagePreview,
        (
          SELECT TOP 1 m.Direction
          FROM TblMessage m
          WHERE m.BusinessID = c.BusinessID AND m.ConversationID = c.ConversationID AND EXISTS (SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm WHERE cm.BusinessID=m.BusinessID AND cm.MessageID=m.MessageID)
          ORDER BY ISNULL(m.ProviderTimestampUtc, m.CreatedAtUtc) DESC, m.CreatedAtUtc DESC
        ) AS LastMessageDirection,
        ai.Mode AS AiMode,
        ai.PauseReason AS AiPauseReason,
        ai.LastHumanReplyAtUtc AS AiLastHumanReplyAtUtc,
        ai.PausedAtUtc AS AiPausedAtUtc,
        (SELECT MAX(e.LastHumanReplyAtUtc)
         FROM dbo.TblHumanEscalation e
         WHERE e.BusinessID=c.BusinessID AND e.ConversationID=c.ConversationID
           AND e.ResolvedAtUtc IS NULL
           AND e.Status IN(N'OPEN',N'ACKNOWLEDGED')) AS EscalationLastHumanReplyAtUtc,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.TblHumanEscalation e
          WHERE e.BusinessID = c.BusinessID AND e.ConversationID = c.ConversationID
            AND ${OPEN_ESCALATION_SQL})
          THEN 1 ELSE 0 END AS HasOpenEscalation,
         (SELECT TOP 1 e.FollowUpPhase
           FROM dbo.TblHumanEscalation e
           WHERE e.BusinessID = c.BusinessID AND e.ConversationID = c.ConversationID
             AND ${OPEN_ESCALATION_SQL}
           ORDER BY e.CreatedAtUtc DESC) AS FollowUpPhase,
        s.AutoReplyEnabled,
        s.EnabledAtUtc AS AiEnabledAtUtc,
        li.ReceivedAtUtc AS LastInboundReceivedAtUtc,
        li.ContentType AS LastInboundContentType,
        CASE WHEN ${INBOX_ANSWERED_SQL} THEN 1 ELSE 0 END AS AnsweredAfterLastInbound,
        lj.Status AS LastInboundJobStatus,
        lj.LastErrorCode AS LastInboundJobErrorCode,
        lj.NotBeforeUtc AS LastInboundJobNotBeforeUtc
     FROM TblConversation c
     INNER JOIN TblContact ct
       ON ct.ContactID = c.ContactID AND ct.BusinessID = c.BusinessID
     ${INBOX_HEALTH_JOINS}
     WHERE c.BusinessID = @businessId
       AND EXISTS (SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv WHERE pv.BusinessID=c.BusinessID AND pv.ConversationID=c.ConversationID)
       ${visibleSql}
       ${params.conversationId ? "AND c.ConversationID=@conversationId" : ""}
       ${filterSql}
       ${cursorSql}
       ${searchSql}
     ORDER BY ISNULL(c.LastMessageAtUtc, c.CreatedAtUtc) DESC,
              c.ConversationID DESC`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      { name: "limit", type: sql.Int, value: limit },
      ...(before ? [
        { name: "beforeId", type: sql.UniqueIdentifier, value: before.conversationId },
      ] : []),
      ...(search ? [{ name: "search", type: sql.NVarChar(96), value: search }] : []),
      {name:"otpMarker",type:sql.NVarChar(200),value:OTP_INBOX_MARKER},
      ...(filter === "REVIEW" ? [{name:"reviewNow",type:sql.DateTime2,value:now}] : []),
      ...(params.conversationId ? [{name:"conversationId",type:sql.UniqueIdentifier,value:params.conversationId}] : []),
    ],
  );

  return result.recordset.map((row) => {
    const aiMode = (row.AiMode as ConversationListItem["aiMode"]) || "AUTO";
    const latestHuman = Math.max(
      row.AiLastHumanReplyAtUtc?.getTime() ?? 0,
      row.EscalationLastHumanReplyAtUtc?.getTime() ?? 0,
      row.AiPausedAtUtc?.getTime() ?? 0,
    );
    return {
      ...mapConversation(row),
      contactExternalKey: row.ContactExternalKey,
      contactDisplayName: row.ContactDisplayName,
      contactPhoneNormalized: row.ContactPhoneNormalized,
      lastMessagePreview: row.LastMessagePreview,
      lastMessageDirection: row.LastMessageDirection
        ? (row.LastMessageDirection as MessageDirection)
        : null,
      aiMode,
      aiPauseReason: row.AiPauseReason,
      hasOpenEscalation: Boolean(row.HasOpenEscalation),
      followUpPhase: row.FollowUpPhase,
      awaitingHumanReply: aiMode==="HUMAN_PAUSED"
        && Boolean(row.LastInboundAtUtc && row.LastInboundAtUtc.getTime()>latestHuman),
      unread: Boolean(
        row.LastInboundAtUtc
        && (!row.LastReadAtUtc || row.LastInboundAtUtc > row.LastReadAtUtc)
      ),
      aiReplyHealth: deriveAiReplyHealth(
        {
          aiMode,
          autoReplyEnabled: Boolean(row.AutoReplyEnabled),
          enabledAtUtc: row.AiEnabledAtUtc,
          lastInboundAtUtc: row.LastInboundReceivedAtUtc,
          lastInboundContentType: row.LastInboundContentType,
          answeredAfterLastInbound: Boolean(row.AnsweredAfterLastInbound),
          lastInboundJob: row.LastInboundJobStatus
            ? {
                status: row.LastInboundJobStatus,
                lastErrorCode: row.LastInboundJobErrorCode,
                notBeforeUtc: row.LastInboundJobNotBeforeUtc,
              }
            : null,
        },
        now,
      ),
    };
  });
}

export async function getConversationForBusiness(params: {
  businessId: string;
  conversationId: string;
}): Promise<Conversation | null> {
  const result = await query<ConversationRow>(
    `SELECT ConversationID, BusinessID, ChannelConnectionID, ContactID, Status,
            LastMessageAtUtc, LastInboundAtUtc, LastOutboundAtUtc,
            CreatedAtUtc, UpdatedAtUtc
     FROM TblConversation
     WHERE BusinessID = @businessId AND ConversationID = @conversationId AND EXISTS (SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv WHERE pv.BusinessID=TblConversation.BusinessID AND pv.ConversationID=TblConversation.ConversationID)`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      {
        name: "conversationId",
        type: sql.UniqueIdentifier,
        value: params.conversationId,
      },
    ],
  );
  const row = result.recordset[0];
  return row ? mapConversation(row) : null;
}

export type MessageListCursor = {
  at: Date;
  createdAtUtc: Date;
  messageId: string;
};

export async function listMessagesForConversation(params: {
  businessId: string;
  conversationId: string;
  limit?: number;
  /** Keyset cursor: load the page of messages strictly older than this message. */
  before?: MessageListCursor | null;
}): Promise<Message[]> {
  const limit = Math.min(Math.max(params.limit ?? 100, 1), 200);
  const before = params.before ?? null;

  // A read-only security activity projection: no raw OTP, no synthetic stored message,
  // and no change to conversation answered/unread/AI state. Legacy evidence is bounded.
  const timeline = `WITH InboxTimeline AS (
  SELECT m.MessageID,m.BusinessID,m.ConversationID,m.ChannelConnectionID,m.ContactID,
         m.Direction,m.Provider,m.ProviderMessageID,m.ContentType,m.TextContent,
         m.Origin,m.ActorUserID,m.ActorName,m.MediaMimeType,m.MediaFileName,
         m.MediaSizeBytes,m.MediaStorageKey,m.QuotedProviderMessageID,m.IsHistorical,
         m.ProviderTimestampUtc,m.ReceivedAtUtc,m.CreatedAtUtc,m.OutboundDeliveredAtUtc
  FROM dbo.TblMessage m
  WHERE m.BusinessID=@businessId AND m.ConversationID=@conversationId
    AND EXISTS (SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm WHERE cm.BusinessID=m.BusinessID AND cm.MessageID=m.MessageID)
    AND EXISTS (SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv WHERE pv.BusinessID=m.BusinessID AND pv.ConversationID=m.ConversationID)
  UNION ALL
  SELECT o.ChallengeID,c.BusinessID,c.ConversationID,c.ChannelConnectionID,c.ContactID,
         N'OUTBOUND',N'baileys',o.ProviderMessageID,N'TEXT',@otpMarker,
         N'SYSTEM',NULL,N'OTP',NULL,NULL,NULL,NULL,NULL,CAST(0 AS bit),
         o.CreatedAtUtc,o.CreatedAtUtc,o.CreatedAtUtc,CAST(NULL AS datetime2)
  FROM dbo.TblOtpChallenge o
  JOIN dbo.TblConversation c ON c.BusinessID=o.BusinessID
  JOIN dbo.TblContact ct ON ct.BusinessID=c.BusinessID AND ct.ContactID=c.ContactID AND ct.PhoneNormalized=o.PhoneNormalized
  JOIN dbo.TblChannelConnection ch ON ch.BusinessID=c.BusinessID AND ch.ChannelConnectionID=c.ChannelConnectionID
  WHERE c.BusinessID=@businessId AND c.ConversationID=@conversationId
    AND ch.Channel=N'WHATSAPP' AND ch.Provider=N'BAILEYS'
    AND o.ProviderMessageID IS NOT NULL AND LEN(o.ProviderMessageID)>0
    AND o.CreatedAtUtc>=ch.CreatedAtUtc
    AND o.CreatedAtUtc>=DATEADD(hour,-24,SYSUTCDATETIME())
    AND EXISTS (SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv WHERE pv.BusinessID=c.BusinessID AND pv.ConversationID=c.ConversationID)
    AND NOT EXISTS (SELECT 1 FROM dbo.TblWhatsAppWorkspaceReset rr WHERE rr.BusinessID=c.BusinessID AND o.CreatedAtUtc<rr.ResetAtUtc)
    AND NOT EXISTS (SELECT 1 FROM dbo.TblWhatsAppPrivacyMode p WHERE p.BusinessID=c.BusinessID AND p.Mode=N'BUSINESS_ONLY'
      AND NOT EXISTS (SELECT 1 FROM dbo.TblWhatsAppApprovedContact a WHERE a.BusinessID=c.BusinessID AND a.PhoneNormalized=ct.PhoneNormalized AND a.ApprovedAtUtc<=o.CreatedAtUtc))
    -- Legacy OTP records lack a channel ID. Fail closed on ambiguity, including old channels.
    AND NOT EXISTS (SELECT 1 FROM dbo.TblChannelConnection other WHERE other.BusinessID=c.BusinessID AND other.Channel=N'WHATSAPP' AND other.Provider=N'BAILEYS' AND other.ChannelConnectionID<>c.ChannelConnectionID)
    AND NOT EXISTS (SELECT 1 FROM dbo.TblConversation other JOIN dbo.TblContact otherCt ON otherCt.BusinessID=other.BusinessID AND otherCt.ContactID=other.ContactID
      WHERE other.BusinessID=c.BusinessID AND other.ChannelConnectionID=c.ChannelConnectionID AND other.ConversationID<>c.ConversationID AND otherCt.PhoneNormalized=ct.PhoneNormalized)
    -- Include tombstones in deduplication so purged messages never reappear as OTP markers.
    AND NOT EXISTS (SELECT 1 FROM dbo.TblMessage existing WHERE existing.BusinessID=c.BusinessID AND existing.ChannelConnectionID=c.ChannelConnectionID
      AND (existing.ProviderMessageID=o.ProviderMessageID OR RIGHT(existing.ProviderMessageID,LEN(o.ProviderMessageID)+1)=N'_'+o.ProviderMessageID))
)`;
  const result = await query<MessageRow>(
    before
      ? `${timeline} SELECT * FROM (
           SELECT TOP (@limit)
              MessageID, BusinessID, ConversationID, ChannelConnectionID, ContactID,
              Direction, Provider, ProviderMessageID, ContentType, TextContent,
              Origin, ActorUserID, ActorName, MediaMimeType, MediaFileName,
              MediaSizeBytes, MediaStorageKey, QuotedProviderMessageID, IsHistorical,
              ProviderTimestampUtc, ReceivedAtUtc, CreatedAtUtc, OutboundDeliveredAtUtc
           FROM InboxTimeline
           WHERE BusinessID = @businessId AND ConversationID = @conversationId
             AND (
               ISNULL(ProviderTimestampUtc, CreatedAtUtc) < @beforeAt
               OR (
                 ISNULL(ProviderTimestampUtc, CreatedAtUtc) = @beforeAt
                 AND (
                   CreatedAtUtc < @beforeCreatedAt
                   OR (
                     CreatedAtUtc = @beforeCreatedAt
                     AND MessageID < @beforeMessageId
                   )
                 )
               )
             )
           ORDER BY ISNULL(ProviderTimestampUtc, CreatedAtUtc) DESC,
                    CreatedAtUtc DESC,
                    MessageID DESC
         ) AS page
         ORDER BY ISNULL(ProviderTimestampUtc, CreatedAtUtc) ASC,
                  CreatedAtUtc ASC,
                  MessageID ASC`
      : `${timeline} SELECT * FROM (
           SELECT TOP (@limit)
              MessageID, BusinessID, ConversationID, ChannelConnectionID, ContactID,
              Direction, Provider, ProviderMessageID, ContentType, TextContent,
              Origin, ActorUserID, ActorName, MediaMimeType, MediaFileName,
              MediaSizeBytes, MediaStorageKey, QuotedProviderMessageID, IsHistorical,
              ProviderTimestampUtc, ReceivedAtUtc, CreatedAtUtc, OutboundDeliveredAtUtc
           FROM InboxTimeline
           WHERE BusinessID = @businessId AND ConversationID = @conversationId
           ORDER BY ISNULL(ProviderTimestampUtc, CreatedAtUtc) DESC,
                    CreatedAtUtc DESC,
                    MessageID DESC
         ) AS page
         ORDER BY ISNULL(ProviderTimestampUtc, CreatedAtUtc) ASC,
                  CreatedAtUtc ASC,
                  MessageID ASC`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      {
        name: "conversationId",
        type: sql.UniqueIdentifier,
        value: params.conversationId,
      },
      { name: "limit", type: sql.Int, value: limit },
      { name: "otpMarker", type: sql.NVarChar(200), value: OTP_INBOX_MARKER },
      ...(before
        ? [
            { name: "beforeAt", type: sql.DateTime2, value: before.at },
            {
              name: "beforeCreatedAt",
              type: sql.DateTime2,
              value: before.createdAtUtc,
            },
            {
              name: "beforeMessageId",
              type: sql.UniqueIdentifier,
              value: before.messageId,
            },
          ]
        : []),
    ],
  );

  return result.recordset.map(mapMessage);
}

export async function countUsageEvents(params: {
  businessId: string;
  eventType: string;
}): Promise<number> {
  const result = await query<{ Cnt: number }>(
    `SELECT COUNT(1) AS Cnt
     FROM TblUsageEvent
     WHERE BusinessID = @businessId AND EventType = @eventType`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
      { name: "eventType", type: sql.NVarChar(64), value: params.eventType },
    ],
  );
  return Number(result.recordset[0]?.Cnt ?? 0);
}

export async function countMessagesForBusiness(params: {
  businessId: string;
}): Promise<number> {
  const result = await query<{ Cnt: number }>(
    `SELECT COUNT(1) AS Cnt FROM TblMessage WHERE BusinessID = @businessId AND EXISTS (SELECT 1 FROM dbo.VwPrivacyCurrentMessage cm WHERE cm.BusinessID=TblMessage.BusinessID AND cm.MessageID=TblMessage.MessageID) AND EXISTS (SELECT 1 FROM dbo.VwPrivacyVisibleConversation pv WHERE pv.BusinessID=TblMessage.BusinessID AND pv.ConversationID=TblMessage.ConversationID)`,
    [
      {
        name: "businessId",
        type: sql.UniqueIdentifier,
        value: params.businessId,
      },
    ],
  );
  return Number(result.recordset[0]?.Cnt ?? 0);
}


export async function markConversationRead(params: {
  businessId: string;
  conversationId: string;
  at?: Date;
}): Promise<void> {
  await query(
    `UPDATE dbo.TblConversation
     SET LastReadAtUtc = CASE
           WHEN LastReadAtUtc IS NULL OR LastReadAtUtc < @at THEN @at
           ELSE LastReadAtUtc END,
         UpdatedAtUtc = SYSUTCDATETIME()
     WHERE BusinessID = @businessId
       AND ConversationID = @conversationId`,
    [
      { name: "at", type: sql.DateTime2, value: params.at ?? new Date() },
      { name: "businessId", type: sql.UniqueIdentifier, value: params.businessId },
      { name: "conversationId", type: sql.UniqueIdentifier, value: params.conversationId },
    ],
  );
}
