import type { BusinessRole } from "@/constants/roles";
import type { KnowledgeCategory } from "@/constants/knowledge";

export type UserStatus = "ACTIVE" | "INACTIVE" | "SUSPENDED";
export type BusinessStatus = "ACTIVE" | "INACTIVE" | "SUSPENDED";
export type MemberStatus = "ACTIVE" | "INACTIVE";
export type ChannelConnectionStatus =
  | "PENDING"
  | "ACTIVE"
  | "INACTIVE"
  | "ERROR"
  | "DISCONNECTED";
/** Selective WhatsApp runtime engine. Default BAILEYS_V6 for existing accounts. */
export type WhatsAppRuntimeEngine = "BAILEYS_V6" | "BAILEYS_V7";

/** Phase 1 compatibility observation (diagnostics only — no auto switch). */
export type CompatibilityStatus =
  | "UNKNOWN"
  | "HEALTHY"
  | "SUSPECT"
  | "DEGRADED_CRYPTO";
export type IntegrationStatus = "PENDING" | "ACTIVE" | "INACTIVE" | "ERROR";
export type PlanStatus = "ACTIVE" | "INACTIVE";
export type SubscriptionStatus =
  | "TRIALING"
  | "ACTIVE"
  | "PAST_DUE"
  | "CANCELED"
  | "INACTIVE"
  | "EXPIRED";

export type User = {
  userId: string;
  email: string;
  fullName: string;
  status: UserStatus;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type Business = {
  businessId: string;
  name: string;
  slug: string;
  category: string;
  countryCode: string;
  locale: string;
  timezone: string;
  status: BusinessStatus;
  onboardingCompletedAtUtc: Date | null;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type BusinessMember = {
  businessMemberId: string;
  businessId: string;
  userId: string;
  role: BusinessRole;
  status: MemberStatus;
  createdAtUtc: Date;
};

export type Session = {
  sessionId: string;
  userId: string;
  tokenHash: string;
  activeBusinessId: string | null;
  expiresAtUtc: Date;
  createdAtUtc: Date;
  revokedAtUtc: Date | null;
};

export type Location = {
  locationId: string;
  businessId: string;
  name: string;
  code: string | null;
  timezone: string | null;
  addressLine: string | null;
  city: string | null;
  phone: string | null;
  isActive: boolean;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type Agent = {
  agentId: string;
  businessId: string;
  name: string;
  roleTitle: string;
  language: string;
  dialect: string | null;
  tone: string | null;
  instructions: string | null;
  isActive: boolean;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type KnowledgeBase = {
  knowledgeBaseId: string;
  businessId: string;
  name: string;
  isActive: boolean;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

/**
 * Lifecycle of a knowledge item (Milestone 2). Expiry is NOT a status:
 * it is derived from validToUtc at retrieval time so an expired row keeps
 * its history untouched. SUPERSEDED = replaced by a newer version;
 * ARCHIVED = retired by the owner. Only ACTIVE rows can be retrieved.
 */
export type KnowledgeItemStatus = "ACTIVE" | "SUPERSEDED" | "ARCHIVED";

export type KnowledgeItem = {
  knowledgeItemId: string;
  knowledgeBaseId: string;
  businessId: string;
  category: KnowledgeCategory;
  title: string;
  content: string;
  topicKey?: string | null;
  topicTitle?: string | null;
  isActive: boolean;
  /**
   * Milestone 2 validity/versioning fields. Optional in the type for
   * backward compatibility with pre-migration fixtures; the repository
   * always populates them (defaults: ACTIVE / 1 / null / null / null /
   * null / []). validFromUtc and validToUtc are inclusive bounds;
   * null means unbounded on that side.
   */
  status?: KnowledgeItemStatus;
  version?: number;
  supersedesId?: string | null;
  validFromUtc?: Date | null;
  validToUtc?: Date | null;
  reviewAtUtc?: Date | null;
  aliases?: string[];
  /**
   * Ranking signals (knowledge-ranking.ts). Optional and currently
   * unpopulated by the repository — no importance/access columns
   * exist yet; absent signals rank neutral. Populating them is a
   * future migration + owner-UI decision, not assumed here.
   */
  importance?: number | null;
  accessCount?: number | null;
  lastAccessedAtUtc?: Date | null;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type ChannelConnection = {
  channelConnectionId: string;
  businessId: string;
  locationId: string | null;
  channel: string;
  provider: string;
  externalAccountKey: string | null;
  displayName: string | null;
  maskedPhone: string | null;
  status: ChannelConnectionStatus;
  isActive: boolean;
  runtimeEngine: WhatsAppRuntimeEngine;
  whatsappHistoryImportEnabled?: boolean | null;
  whatsappResetAtUtc?: Date | null;
  compatibilityStatus: CompatibilityStatus | null;
  compatibilityReason: string | null;
  compatibilityUpdatedAt: Date | null;
  recommendedRuntimeEngine: WhatsAppRuntimeEngine | null;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type ConversationStatus = "OPEN" | "CLOSED";
export type MessageDirection = "INBOUND" | "OUTBOUND";
export type MessageContentType = "TEXT" | "UNKNOWN" | "IMAGE" | "AUDIO" | "VIDEO" | "DOCUMENT" | "STICKER";
export type MessageOrigin = "CUSTOMER" | "AI" | "HUMAN" | "SYSTEM" | "UNKNOWN";

export type Contact = {
  contactId: string;
  businessId: string;
  channelConnectionId: string;
  externalContactKey: string;
  displayName: string | null;
  phoneNormalized: string | null;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type Conversation = {
  conversationId: string;
  businessId: string;
  channelConnectionId: string;
  contactId: string;
  status: ConversationStatus;
  lastMessageAtUtc: Date | null;
  lastInboundAtUtc: Date | null;
  lastOutboundAtUtc: Date | null;
  lastReadAtUtc?: Date | null;
  isArchived?: boolean;
  isPinned?: boolean;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type Message = {
  messageId: string;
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
  mediaMimeType?: string | null;
  mediaFileName?: string | null;
  mediaSizeBytes?: number | null;
  mediaAvailable?: boolean;
  quotedProviderMessageId?: string | null;
  isHistorical?: boolean;
  /** Positive provider receipt only; absence is not failure or delivery. */
  deliveryEvidence?: "DELIVERED" | "UNCONFIRMED" | "UNKNOWN";
  outboundDeliveredAtUtc?: Date;
  providerTimestampUtc: Date | null;
  receivedAtUtc: Date;
  createdAtUtc: Date;
};

export type ConversationAiMode = "AUTO" | "HUMAN_PAUSED" | "SAFETY_PAUSED";

export type ConversationListItem = Conversation & {
  contactExternalKey: string;
  contactDisplayName: string | null;
  contactPhoneNormalized: string | null;
  lastMessagePreview: string | null;
  lastMessageDirection: MessageDirection | null;
  aiMode: ConversationAiMode;
  aiPauseReason: string | null;
  /** Open follow-up cases are independent of AI mode and archive state. */
  hasOpenEscalation?: boolean;
  followUpPhase?: string | null;
  /** Customer sent an inbound after the last human reply while HUMAN_PAUSED. */
  awaitingHumanReply?: boolean;
  unread: boolean;
  /** Null when nothing is awaiting an AI reply (or AI isn't responsible). */
  aiReplyHealth: AiReplyHealth | null;
};

export type AiReplyHealthReason =
  | "AI_DISABLED"
  | "WORKER_STALLED"
  | "NOT_SCHEDULED"
  | "UNSUPPORTED_CONTENT"
  | "AI_GENERATION_FAILED"
  | "WHATSAPP_SEND_FAILED"
  | "QUOTA_EXCEEDED"
  | "AGENT_UNAVAILABLE"
  | "DESTINATION_UNAVAILABLE"
  | "LOOP_GUARD"
  | "UNKNOWN";

export type AiReplyHealth = {
  state: "REPLYING" | "FAILED" | "DISABLED";
  reason: AiReplyHealthReason | null;
  errorCode: string | null;
};

export type AiReplyJobStatus =
  | "PENDING"
  | "PROCESSING"
  | "SENT"
  | "SKIPPED"
  | "FAILED"
  | "COALESCED";

export type HumanTakeoverResumePolicy =
  | "AFTER_30_MIN"
  | "AFTER_60_MIN"
  | "AFTER_120_MIN"
  | "AFTER_240_MIN"
  | "END_OF_DAY"
  | "MANUAL";

export type ChannelAiSetting = {
  channelAiSettingId: string;
  businessId: string;
  channelConnectionId: string;
  agentId: string;
  autoReplyEnabled: boolean;
  enabledAtUtc: Date | null;
  debounceMs: number;
  humanTakeoverResumePolicy: HumanTakeoverResumePolicy;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type AiReplyJob = {
  aiReplyJobId: string;
  businessId: string;
  channelConnectionId: string;
  conversationId: string;
  contactId: string;
  triggerMessageId: string;
  status: AiReplyJobStatus;
  notBeforeUtc: Date;
  attemptCount: number;
  leaseUntilUtc: Date | null;
  leaseToken: string | null;
  leaseOwner: string | null;
  leaseVersion: number;
  outboundUnknownCount: number;
  startedAtUtc: Date | null;
  completedAtUtc: Date | null;
  lastErrorCode: string | null;
  generatedReplyText: string | null;
  generatedModel: string | null;
  generatedAtUtc: Date | null;
  outboundProviderMessageId: string | null;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type ConversationAiState = {
  businessId: string;
  conversationId: string;
  mode: ConversationAiMode;
  pausedAtUtc: Date | null;
  pauseReason: string | null;
  resumedAtUtc: Date | null;
  lastHumanOutboundProviderMessageId: string | null;
  lastHumanReplyAtUtc?: Date | null;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type WhatsappOutboundOrigin = "DRVOWA_API" | "HUMAN_MANUAL";

export type WhatsappOutboundObservation = {
  outboundObservationId: string;
  businessId: string;
  channelConnectionId: string;
  conversationId: string | null;
  contactId: string | null;
  providerMessageId: string;
  origin: WhatsappOutboundOrigin;
  phoneNormalized: string | null;
  externalContactKey: string | null;
  occurredAtUtc: Date | null;
  createdAtUtc: Date;
};

export type AiConversationGuard = {
  businessId: string;
  conversationId: string;
  pausedUntilUtc: Date | null;
  pauseReason: string | null;
  triggeredAtUtc: Date | null;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type Integration = {
  integrationId: string;
  businessId: string;
  type: string;
  status: IntegrationStatus;
  externalReference: string | null;
  configJson: string | null;
  baseUrl?: string | null;
  inboundApiKeyHash?: string | null;
  secretCiphertext?: string | null;
  capabilitiesJson?: string | null;
  lastHealthAtUtc?: Date | null;
  lastHealthStatus?: string | null;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type UsageEvent = {
  usageEventId: string;
  businessId: string;
  eventType: string;
  quantity: number;
  occurredAtUtc: Date;
  metadataJson: string | null;
  usageKey?: string | null;
};

export type PlanBillingInterval = "MONTHLY" | "ANNUAL";

export type Plan = {
  planId: string;
  code: string;
  displayName: string;
  status: PlanStatus;
  maxWhatsAppConnections?: number | null;
  maxAgents?: number | null;
  maxActiveKnowledgeItems?: number | null;
  monthlyAiReplies?: number | null;
  monthlyWhatsAppOutbound?: number | null;
  monthlyPriceAmount?: number | null;
  currencyCode?: string | null;
  billingInterval?: PlanBillingInterval | null;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type PlatformAdminRole = "SUPER_ADMIN" | "BILLING_ADMIN";

export type PlatformAdmin = {
  platformAdminId: string;
  userId: string;
  role: PlatformAdminRole;
  isActive: boolean;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type ManualPaymentStatus =
  | "AWAITING_TRANSFER"
  | "PENDING"
  | "APPROVED"
  | "REJECTED"
  | "CANCELED";

export type ManualPaymentMethod = "INSTAPAY";

export type ManualPaymentRequest = {
  billingInterval?: PlanBillingInterval;
  discountCode?: string | null;
  subtotalMinor?: number | null;
  discountMinor?: number | null;
  paymentRequestId: string;
  businessId: string;
  requestedPlanId: string;
  requestedPlanCode: string;
  requestedPlanDisplayName: string;
  paymentMethod: ManualPaymentMethod;
  currencyCode: string;
  amount: number;
  paymentReference: string;
  payerName: string | null;
  transferReference: string | null;
  customerNote: string | null;
  status: ManualPaymentStatus;
  createdByUserId: string;
  submittedByUserId: string | null;
  submittedAtUtc: Date | null;
  reviewedByUserId: string | null;
  reviewedAtUtc: Date | null;
  reviewNote: string | null;
  approvedSubscriptionId: string | null;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type Subscription = {
  billingInterval?: PlanBillingInterval;
  subscriptionId: string;
  businessId: string;
  planId: string;
  status: SubscriptionStatus;
  periodStartUtc: Date | null;
  periodEndUtc: Date | null;
  providerName?: string | null;
  externalCustomerId?: string | null;
  externalSubscriptionId?: string | null;
  createdAtUtc: Date;
  updatedAtUtc: Date;
};

export type AuditEvent = {
  auditEventId: string;
  businessId: string | null;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  occurredAtUtc: Date;
  metadataJson: string | null;
};

export type AuthSessionView = {
  sessionId: string;
  userId: string;
  email: string;
  fullName: string;
  activeBusinessId: string | null;
  expiresAtUtc: Date;
};
