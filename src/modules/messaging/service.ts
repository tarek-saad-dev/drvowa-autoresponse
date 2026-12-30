import { isMissingObjectError, withTransaction } from "@/lib/db";
import {
  ForbiddenError,
  NotFoundError,
} from "@/lib/tenancy/errors";
import { maybeScheduleAiReplyAfterInbound } from "@/modules/ai/schedule";
import { pauseConversationAi } from "@/modules/ai/conversation-state-repository";
import { hadRecentlyResolvedFollowUp, recordCustomerFollowUpReply } from "@/modules/escalations/followup-service";
import { recordCustomerPulseFollowUp } from "@/modules/pulse/action-tracking";
import { explicitlyReportedRecurrence } from "@/modules/escalations/followup-policy";
import { countOpenEscalations, createEscalation, isEscalationOwnerPhone, requestsHumanAgent } from "@/modules/escalations/service";
import type { ConversationListItem, Message } from "@/types/domain";

import {
  normalizeInboundContent,
  parseOptionalUtc,
  type InboundWhatsAppDto,
} from "./content";
import * as repo from "./repository";
import { canonicalizeWhatsAppContactIdentity } from "./whatsapp-identity";
import { isBeforeWhatsAppReset } from "./workspace-reset-policy";
import { blocksPrivateContact, blocksAiContact } from "./private-contact-service";
import { classifyBlockedWhatsAppSource } from "./whatsapp-source-guard";
import { isCampaignOptOutRequest, recordCampaignOptOut } from "./campaign-optout";
import { isExplicitCampaignOptIn, recordExplicitCampaignOptIn } from "./campaign-permission";
import { sql } from "@/lib/db";
import { hasPrivateConfirmationReference } from "@/modules/otp/message-confirmation-policy";
import { acceptMessageConfirmation } from "@/modules/otp/message-confirmation-service";
import {isMessageConfirmationV2Available} from "@/modules/otp/message-confirmation-v2-admission";

export type IngestOutcome =
  | {
      outcome: "accepted";
      messageId: string;
      conversationId: string;
      contactId: string;
      businessId: string;
    }
  | {
      outcome: "duplicate";
      messageId: string;
      conversationId: string;
      contactId: string;
      businessId: string;
    }
  | {
      outcome: "ignored";
      reason:
        | "from_me"
        | "group"
        | "broadcast"
        | "newsletter"
        | "call"
        | "not_live_notify"
        | "inactive_connection"
        | "private_contact"
        | "before_workspace_reset"
        | "login_confirmation";
    };

const USAGE_EVENT = "WHATSAPP_INBOUND_MESSAGE";

/**
 * Idempotent inbound ingest. BusinessID is resolved server-side from accountKey.
 */
export async function ingestWhatsAppInbound(
  dto: InboundWhatsAppDto,
): Promise<IngestOutcome> {
  if (dto.fromMe) {
    return { outcome: "ignored", reason: "from_me" };
  }
  // Reject origin types before resolving contacts or creating conversations/AI tasks.
  const blockedSource = classifyBlockedWhatsAppSource(dto);
  if (blockedSource) {
    return { outcome: "ignored", reason: blockedSource };
  }
  if (dto.isGroup) {
    return { outcome: "ignored", reason: "group" };
  }
  if (dto.upsertType.toLowerCase() !== "notify") {
    return { outcome: "ignored", reason: "not_live_notify" };
  }

  const connection = await repo.resolveChannelByExternalAccountKey(
    dto.accountKey,
  );
  if (!connection) {
    throw new NotFoundError("Unknown WhatsApp account");
  }

  if (
    !connection.isActive
    || connection.status === "INACTIVE"
    || connection.status === "DISCONNECTED"
  ) {
    return { outcome: "ignored", reason: "inactive_connection" };
  }

  const businessId = connection.businessId;
  const channelConnectionId = connection.channelConnectionId;
  const identity = canonicalizeWhatsAppContactIdentity({
    externalContactKey: dto.externalContactKey,
  });
  const phoneNormalized = identity.phoneNormalized;
  if (await blocksPrivateContact(businessId, phoneNormalized)) return { outcome: "ignored", reason: "private_contact" };
  const normalized = normalizeInboundContent(dto.content);
  const providerTimestampUtc = parseOptionalUtc(dto.messageTimestamp);
  const receivedAtUtc =
    parseOptionalUtc(dto.receivedAt) ?? new Date();
  const messageAt = providerTimestampUtc ?? receivedAtUtc;
  if (isBeforeWhatsAppReset(connection.whatsappResetAtUtc, providerTimestampUtc ?? parseOptionalUtc(dto.receivedAt))) return {outcome:"ignored",reason:"before_workspace_reset"};
  // Product-specific explicit confirmation is private authentication evidence, not an
  // ordinary chat, AI input or an opt-in. Only the S2S live inbound path can call the
  // confirmation service; invalid, wrong-sender and disabled attempts never authenticate.
  if(normalized.contentType==="TEXT"&&hasPrivateConfirmationReference(normalized.textContent)){
    if(connection.status==="ACTIVE"&&connection.externalAccountKey===dto.accountKey){
      const confirmationChannel={businessId,channelConnectionId,accountKey:connection.externalAccountKey};
      if(isMessageConfirmationV2Available()){
        // The hard gate currently prevents import/processing; if later approved,
        // private references remain private and any missing proof fails closed.
        try{
          const {acceptProductionMessageConfirmationV2}=await import("@/modules/otp/message-confirmation-v2");
          await acceptProductionMessageConfirmationV2(confirmationChannel,dto);
        }catch{/* No generic ingestion, fallback or logging of private proof. */}
      }else{
        await acceptMessageConfirmation(confirmationChannel,dto);
      }
    }
    return {outcome:"ignored",reason:"login_confirmation"};
  }
  const ownerMessage = await isEscalationOwnerPhone(businessId, phoneNormalized);
  const customerStoppedOffers = !ownerMessage && normalized.contentType === "TEXT"
    && isCampaignOptOutRequest(normalized.textContent);
  const wantsHuman = !ownerMessage && normalized.contentType === "TEXT"
    && Boolean(normalized.textContent && requestsHumanAgent(normalized.textContent));

  const outcome = await withTransaction(async (trx) => {
    const contact = await repo.upsertContact(
      {
        businessId,
        channelConnectionId,
        externalContactKey: identity.canonicalExternalContactKey,
        phoneNormalized,
      },
      trx,
    );

    const conversation = await repo.upsertOpenConversation(
      {
        businessId,
        channelConnectionId,
        contactId: contact.contactId,
      },
      trx,
    );

    const { message, inserted } = await repo.insertMessageIdempotent(
      {
        businessId,
        conversationId: conversation.conversationId,
        channelConnectionId,
        contactId: contact.contactId,
        direction: "INBOUND",
        provider: "baileys",
        origin: "CUSTOMER",
        providerMessageId: dto.providerMessageId,
        contentType: normalized.contentType,
        textContent: normalized.textContent,
        providerTimestampUtc,
        receivedAtUtc,
      },
      trx,
    );

    if (!inserted) {
      return {
        outcome: "duplicate" as const,
        messageId: message.messageId,
        conversationId: conversation.conversationId,
        contactId: contact.contactId,
        businessId,
      };
    }

    if (customerStoppedOffers) {
      await recordCampaignOptOut({
        businessId, channelConnectionId, phoneNormalized,
        providerMessageId: dto.providerMessageId,
      }, trx);
    }

    // An exact, business-named inbound sentence is the only automatic
    // marketing opt-in; unrelated customer conversations are never inferred.
    // An OWNER may also opt in from a separate, genuine inbound test phone.
    // Sender/fromMe and non-live messages were already rejected above.
    const optInCandidate = normalized.contentType === "TEXT"
      && /^(?:أوافق على استقبال عروض |اشترك في عروض |i agree to receive whatsapp offers from )/iu
        .test(normalized.textContent?.trim() || "");
    if (optInCandidate) {
      const business = await trx.query<{ Name: string }>(
        "SELECT Name FROM dbo.TblBusiness WHERE BusinessID=@businessId AND Status=N'ACTIVE'",
        [{ name: "businessId", type: sql.UniqueIdentifier, value: businessId }],
      );
      if (business.recordset[0] && isExplicitCampaignOptIn(
        normalized.textContent, business.recordset[0].Name,
      )) {
        await recordExplicitCampaignOptIn({
          businessId, channelConnectionId, phoneNormalized,
          providerMessageId: dto.providerMessageId,
          evidenceText: normalized.textContent!,
        }, trx);
      }
    }

    await repo.touchConversationInbound(
      {
        businessId,
        conversationId: conversation.conversationId,
        at: messageAt,
      },
      trx,
    );

    await repo.insertUsageEventInTrx(
      {
        businessId,
        eventType: USAGE_EVENT,
        quantity: 1,
        occurredAtUtc: receivedAtUtc,
        metadata: {
          channelConnectionId,
          conversationId: conversation.conversationId,
          providerMessageId: dto.providerMessageId,
          messageId: message.messageId,
        },
      },
      trx,
    );

    if (wantsHuman) {
      await pauseConversationAi({
        businessId,
        conversationId: conversation.conversationId,
        mode: "HUMAN_PAUSED",
        pauseReason: "ESCALATION",
      }, trx);
    } else if (!ownerMessage && !(await blocksAiContact(businessId, phoneNormalized, messageAt))) {
      await maybeScheduleAiReplyAfterInbound(
        {
          businessId,
          channelConnectionId,
          conversationId: conversation.conversationId,
          contactId: contact.contactId,
          triggerMessageId: message.messageId,
          contentType: normalized.contentType,
          messageReceivedAt: receivedAtUtc,
        },
        trx,
      );
    }

    return {
      outcome: "accepted" as const,
      messageId: message.messageId,
      conversationId: conversation.conversationId,
      contactId: contact.contactId,
      businessId,
    };
  });
  if (outcome.outcome === "accepted" && !ownerMessage) {

    if (wantsHuman) {
      // Explicit request already paused the AI transactionally. Notification
      // creation is isolated so a transient alert issue never loses inbound.
      try {
        const created = await createEscalation({
          businessId,
          conversationId: outcome.conversationId,
          reasonCode: "CUSTOMER_REQUEST",
          reason: "العميل طلب التحدث مع موظف بشري أو مسؤول.",
        });
        void created;
      } catch (error) {
        console.warn("[inbound] escalation_enqueue_failed", {
          reason: error instanceof Error ? error.name : "UNKNOWN",
        });
      }
    }
    // Reopen a previous confirmed case only when the same customer explicitly
    // says the SAME issue has returned; never reopen from a generic new question.
    if (!wantsHuman && explicitlyReportedRecurrence(normalized.textContent)) {
      try {
        if (await hadRecentlyResolvedFollowUp({
          businessId,
          conversationId: outcome.conversationId,
          atUtc: receivedAtUtc,
        })) {
          await createEscalation({
            businessId,
            conversationId: outcome.conversationId,
            reasonCode: "ISSUE_RECURRED",
            reason: "العميل أكد إن نفس المشكلة رجعت بعد إغلاق متابعة سابقة.",
            pauseAi: true,
          });
        }
      } catch (error) {
        console.warn("[inbound] followup_reopen_failed", {
          reason: error instanceof Error ? error.name : "UNKNOWN",
        });
      }
    }

    // Persist customer progress. This never sends templated apologies.
    // Only an explicit confirmation AFTER a human reply can close a case.
    try {
      await withTransaction(trx => recordCustomerFollowUpReply({
        businessId,
        conversationId: outcome.conversationId,
        messageId: outcome.messageId,
        text: normalized.textContent,
        receivedAtUtc,
      }, trx));
    } catch (error) {
      // A follow-up projection failure must not lose the customer's message.
      console.warn("[inbound] followup_transition_failed", {
        reason: error instanceof Error ? error.name : "UNKNOWN",
      });
    }
    // Strong explicit unanswered reply after human intervention: re-queue the
    // existing Pulse request. Ordinary thanks never reopens it.
    try {
      await withTransaction(trx => recordCustomerPulseFollowUp({
        businessId,
        conversationId: outcome.conversationId,
        text: normalized.textContent,
        receivedAtUtc,
      }, trx));
    } catch (error) {
      console.warn("[inbound] pulse_followup_transition_failed", {
        reason: error instanceof Error ? error.name : "UNKNOWN",
      });
    }
  }
  return outcome;
}

export async function listInboxConversations(params: {
  businessId: string;
  limit?: number;
  before?: repo.ConversationPageCursor | null;
  search?: string;
  filter?: repo.ConversationFilter;
  conversationId?: string;
}): Promise<ConversationListItem[]> {
  return repo.listConversationsForBusiness(params);
}

export async function getInboxConversationCounts(params: {
  businessId: string;
}): Promise<{ total: number; unread: number; followUp: number; review: number }> {
  const [counts, followUp, review] = await Promise.all([
    repo.countConversationsForBusiness(params),
    // Keep the review count independent of page size and search.
    // Promise order is preserved below.
    countOpenEscalations(params.businessId).catch((error: unknown) => {
      // Old workspaces may not have escalations storage yet.
      if (isMissingObjectError(error)) return 0;
      throw error;
    }),
    repo.countReviewConversationsForBusiness(params),
  ]);
  return { ...counts, followUp, review };
}

export async function getDashboardDailyActivity(params: {
  businessId: string;
}): Promise<{
  conversationsToday: number;
  interventionsToday: number | null;
} | null> {
  return repo.getDashboardDailyActivity(params);
}

export async function listInboxMessages(params: {
  businessId: string;
  conversationId: string;
  limit?: number;
  before?: {
    at: Date;
    createdAtUtc: Date;
    messageId: string;
  } | null;
}): Promise<Message[]> {
  const conversation = await repo.getConversationForBusiness({
    businessId: params.businessId,
    conversationId: params.conversationId,
  });
  if (!conversation) {
    throw new NotFoundError("Conversation not found");
  }
  // Defense-in-depth: never leak cross-tenant by id alone
  if (conversation.businessId !== params.businessId) {
    throw new ForbiddenError("Conversation access denied");
  }
  return repo.listMessagesForConversation({
    businessId: params.businessId,
    conversationId: params.conversationId,
    limit: params.limit,
    before: params.before ?? null,
  });
}

export { resolveChannelByExternalAccountKey } from "./repository";
