import { sql, query, withTransaction, type TransactionClient } from "@/lib/db";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/tenancy/errors";
import { writeAuditEvent } from "@/modules/audit/service";
import { purgeAccount, type RuntimePurgeResult } from "@/modules/channels/runtime-client";

/**
 * Permanent workspace deletion (platform SUPER_ADMIN only, enforced by the
 * API route). Deletes every row tied to one business in FK-safe order inside
 * a single transaction, after purging its WhatsApp runtime accounts.
 *
 * Runtime policy: purge (live session + V6/V7 credential directories +
 * registry entry, via POST /api/accounts/{key}/purge) runs BEFORE any
 * database deletion. A partial purge (HTTP 207 / complete:false) or a
 * network error aborts deletion (nothing is removed) unless the admin
 * explicitly forces it — an orphaned live WhatsApp session fighting a
 * future re-pair is exactly the failure this feature exists to prevent.
 * Purge is idempotent: a missing runtime account counts as complete.
 */

type DeleteSpec = {
  table: string;
  where: string;
  /**
   * Table arrives with a not-yet-applied migration (117/119/120/121/122):
   * the DELETE is OBJECT_ID-guarded so workspace deletion (complete
   * forgetting) still works before those migrations land, instead of
   * failing the whole transaction on a missing table.
   */
  optional?: boolean;
};

/**
 * Generous per-request timeout for the deletion transaction only.
 * Production failure 2026-12-23: a DELETE over a large/locked table
 * exceeded the pool default requestTimeout (15s) and tedious then failed
 * to cancel it ("Failed to cancel request in 5000ms"), aborting the whole
 * deletion. The rest of the app keeps the default.
 */
export const WORKSPACE_DELETE_REQUEST_TIMEOUT_MS = 120_000;

/**
 * Rows per DELETE statement. Chunking keeps every single statement well
 * inside the request timeout even for huge tables (messages/contacts),
 * while all chunks stay in the one transaction, so atomicity and the
 * per-table row counts are preserved. Locks are still held to commit;
 * chunking bounds statement time, not total lock time.
 */
export const WORKSPACE_DELETE_CHUNK_ROWS = 5_000;

const B = "BusinessID = @businessId";

/** FK-safe deletion order derived from db/migrations (children before parents). */
export const WORKSPACE_DELETE_SPECS: DeleteSpec[] = [
  { table: "TblWhatsappOutboundObservation", where: B },
  { table: "TblWhatsAppWorkspaceReset", where: B },
  { table: "TblWhatsAppRetentionPreference", where: B },
  { table: "TblWhatsAppRemovedContact", where: B },
  { table: "TblWhatsAppPrivateContact", where: B },
  { table: "TblWhatsAppPrivacyMode", where: B },
  { table: "TblWhatsAppMediaPurge", where: B },
  { table: "TblWhatsAppLabel", where: B },
  { table: "TblWhatsAppContactLabel", where: B },
  { table: "TblWhatsAppCampaignThrottle", where: B },
  { table: "TblWhatsAppCampaignRunItem", where: B },
  { table: "TblWhatsAppCampaignRun", where: B },
  { table: "TblWhatsAppCampaignPreflightRecipient", where: B },
  { table: "TblWhatsAppCampaignPreflight", where: B },
  { table: "TblWhatsAppLabelCampaignDraft", where: B },
  { table: "TblWhatsAppCampaignPermission", where: B },
  { table: "TblWhatsAppCampaignOptOut", where: B },
  { table: "TblWhatsAppApprovedContact", where: B },
  { table: "TblUsageReservation", where: B },
  { table: "TblUsagePeriodCounter", where: B },
  { table: "TblUsageEvent", where: B },
  // Sessions pointing at this workspace only; the users themselves survive
  // unless they are sole-workspace owners (handled separately below).
  { table: "TblSession", where: "ActiveBusinessID = @businessId" },
  { table: "TblSaasFinancialOutbox", where: B },
  { table: "TblRuntimeInboundReceipt", where: B },
  // Disconnect-alert ledger (migration 122) FKs to the incident below.
  { table: "TblWhatsAppDisconnectAlertNotification", where: B, optional: true },
  { table: "TblReliabilityIncident", where: B },
  { table: "TblReliabilityHandoffReturn", where: B },
  { table: "TblPulseSignal", where: B },
  { table: "TblPulseMessageScan", where: B },
  { table: "TblPulseAiAssessment", where: B },
  { table: "TblPricingFreeTrial", where: B },
  { table: "TblPricingCreditWallet", where: B },
  { table: "TblPricingCreditEvent", where: B },
  { table: "TblPricingAddonReplyAllocation", where: B },
  {
    table: "TblPricingAddonReceipt",
    where:
      "InvoiceID IN (SELECT InvoiceID FROM TblPricingAddonInvoice WHERE BusinessID = @businessId)",
  },
  { table: "TblPricingAddonInvoice", where: B },
  { table: "TblPricingAddonEntitlement", where: B },
  { table: "TblPricingAddonOrder", where: B },
  { table: "TblOtpChallenge", where: B },
  // M5 knowledge-gap drafts/events (draft FK to TblKnowledgeItem, event
  // FK to TblConversation + TblBusiness): before knowledge/conversation.
  { table: "TblKnowledgeGapDraft", where: B, optional: true },
  { table: "TblKnowledgeGapEvent", where: B, optional: true },
  // M3 derived knowledge embeddings (FK to TblKnowledgeItem + TblBusiness).
  { table: "TblKnowledgeEmbedding", where: B, optional: true },
  { table: "TblKnowledgeItem", where: B },
  {
    table: "TblKnowledgeIngestProposal",
    where:
      "SessionID IN (SELECT KnowledgeIngestSessionID FROM TblKnowledgeIngestSession WHERE BusinessID = @businessId)",
  },
  { table: "TblKnowledgeIngestSession", where: B },
  { table: "TblKnowledgeBase", where: B },
  { table: "TblIntegrationPairing", where: B },
  { table: "TblIntegrationEventLog", where: B },
  { table: "TblHumanEscalationSetting", where: B },
  { table: "TblFollowUpEvent", where: B },
  { table: "TblHumanEscalation", where: B },
  { table: "TblErpSyncState", where: B },
  { table: "TblIntegration", where: B },
  { table: "TblErpServiceCatalog", where: B },
  { table: "TblErpInvoiceLineMirror", where: B },
  { table: "TblErpInvoiceMirror", where: B },
  { table: "TblCrmNote", where: B },
  { table: "TblCrmFollowUp", where: B },
  { table: "TblCrmCustomerTag", where: B },
  { table: "TblCrmTag", where: B },
  { table: "TblCrmCustomerPhone", where: B },
  { table: "TblCrmContactLink", where: B },
  { table: "TblCrmCampaignBuilderSession", where: B },
  { table: "TblCrmAudienceSnapshotMember", where: B },
  { table: "TblCrmAudienceSnapshot", where: B },
  { table: "TblCrmSegment", where: B },
  { table: "TblCrmAudienceQueryAudit", where: B },
  { table: "TblCrmActivity", where: B },
  { table: "TblCrmCustomer", where: B },
  // M4 derived customer facts + extraction watermark (FK to TblContact,
  // TblConversation, TblBusiness; facts also self-reference via
  // SupersededByID, nulled before the spec loop below): must go before
  // TblConversation/TblContact/TblBusiness below.
  { table: "TblCustomerFact", where: B, optional: true },
  { table: "TblCustomerFactExtractionState", where: B, optional: true },
  // M1 derived conversation memory (FK to TblConversation + TblBusiness):
  // must go before TblConversation/TblBusiness below.
  { table: "TblConversationMemory", where: B, optional: true },
  { table: "TblConversationAiState", where: B },
  { table: "TblChannelAiSetting", where: B },
  { table: "TblBillingScheduledChange", where: B },
  {
    table: "TblBillingRefund",
    where:
      "PaymentRequestID IN (SELECT PaymentRequestID FROM TblManualPaymentRequest WHERE BusinessID = @businessId) OR InvoiceID IN (SELECT InvoiceID FROM TblBillingInvoice WHERE BusinessID = @businessId)",
  },
  {
    table: "TblBillingReceipt",
    where:
      "InvoiceID IN (SELECT InvoiceID FROM TblBillingInvoice WHERE BusinessID = @businessId)",
  },
  { table: "TblBillingInvoice", where: B },
  { table: "TblBillingCustomerRefundRequest", where: B },
  { table: "TblManualPaymentRequest", where: B },
  { table: "TblSubscription", where: B },
  { table: "TblAuditEvent", where: B },
  { table: "TblAiReplyJob", where: B },
  { table: "TblMessage", where: B },
  { table: "TblAiProviderUsage", where: B },
  { table: "TblAiConversationGuard", where: B },
  { table: "TblConversation", where: B },
  { table: "TblContact", where: B },
  { table: "TblChannelConnection", where: B },
  { table: "TblLocation", where: B },
  { table: "TblAgent", where: B },
  { table: "TblBusinessMember", where: B },
];

export type WorkspaceDeletePreview = {
  businessId: string;
  name: string;
  slug: string;
  status: string;
  counts: Record<string, number>;
  channels: { maskedPhone: string | null; status: string; hasRuntimeSession: boolean }[];
  owners: { userId: string; email: string; willBeDeleted: boolean; reason: string }[];
};

export type WorkspaceDeleteResult = {
  businessId: string;
  slug: string;
  deletedRows: Record<string, number>;
  totalDeletedRows: number;
  ownersDeleted: string[];
  ownersKept: { userId: string; reason: string }[];
  runtime: { purged: number; failures: { accountKey: string; error: string }[]; forced: boolean };
};

type Deps = {
  purge?: (accountKey: string) => Promise<RuntimePurgeResult>;
  runTransaction?: typeof withTransaction;
  runQuery?: typeof query;
};

const input = (businessId: string) => [
  { name: "businessId", type: sql.UniqueIdentifier, value: businessId },
];

async function loadBusiness(businessId: string, deps: Deps) {
  const runQuery = deps.runQuery ?? query;
  const result = await runQuery<{ BusinessID: string; Name: string; Slug: string; Status: string }>(
    "SELECT BusinessID, Name, Slug, Status FROM TblBusiness WHERE BusinessID = @businessId",
    input(businessId),
  );
  const business = result.recordset[0];
  if (!business) throw new NotFoundError("مساحة العمل غير موجودة");
  return business;
}

async function loadOwners(businessId: string, deps: Deps) {
  const runQuery = deps.runQuery ?? query;
  const result = await runQuery<{
    UserID: string;
    Email: string;
    OtherMemberships: number;
    IsPlatformAdmin: number;
    DiscountCodes: number;
    ExternalRefs: number;
  }>(
    `SELECT u.UserID, u.Email,
       (SELECT COUNT(*) FROM TblBusinessMember m2
         WHERE m2.UserID = u.UserID AND m2.BusinessID <> @businessId) AS OtherMemberships,
       (SELECT COUNT(*) FROM TblPlatformAdmin pa WHERE pa.UserID = u.UserID) AS IsPlatformAdmin,
       (SELECT COUNT(*) FROM TblPricingDiscountCode dc WHERE dc.CreatedByUserID = u.UserID) AS DiscountCodes,
       ((SELECT COUNT(*) FROM TblMessage msg
          WHERE msg.ActorUserID = u.UserID AND msg.BusinessID <> @businessId)
        + (SELECT COUNT(*) FROM TblCrmActivity act
          WHERE act.ActorUserID = u.UserID AND act.BusinessID <> @businessId)
        + (SELECT COUNT(*) FROM TblManualPaymentRequest pr
          WHERE pr.ReviewedByUserID = u.UserID AND pr.BusinessID <> @businessId)) AS ExternalRefs
     FROM TblBusinessMember m
     JOIN TblUser u ON u.UserID = m.UserID
     WHERE m.BusinessID = @businessId AND m.Role = 'OWNER'`,
    input(businessId),
  );
  return result.recordset.map((row) => {
    const reason =
      row.OtherMemberships > 0
        ? "يملك مساحات عمل أخرى"
        : row.IsPlatformAdmin > 0
          ? "أدمن منصة"
          : row.DiscountCodes > 0
            ? "أنشأ أكواد خصم مرتبطة بحسابه"
            : row.ExternalRefs > 0
              ? "له نشاط مسجل في مساحات أخرى"
              : "مالك هذه المساحة فقط";
    return {
      userId: row.UserID,
      email: row.Email,
      willBeDeleted: reason === "مالك هذه المساحة فقط",
      reason,
    };
  });
}

export async function previewWorkspaceDeletion(
  businessId: string,
  deps: Deps = {},
): Promise<WorkspaceDeletePreview> {
  const runQuery = deps.runQuery ?? query;
  const business = await loadBusiness(businessId, deps);
  const countsResult = await runQuery<Record<string, number>>(
    `SELECT
       (SELECT COUNT(*) FROM TblBusinessMember WHERE BusinessID = @businessId) AS members,
       (SELECT COUNT(*) FROM TblConversation WHERE BusinessID = @businessId) AS conversations,
       (SELECT COUNT(*) FROM TblMessage WHERE BusinessID = @businessId) AS messages,
       (SELECT COUNT(*) FROM TblContact WHERE BusinessID = @businessId) AS contacts,
       (SELECT COUNT(*) FROM TblKnowledgeItem WHERE BusinessID = @businessId) AS knowledgeItems,
       (SELECT COUNT(*) FROM TblAgent WHERE BusinessID = @businessId) AS agents,
       (SELECT COUNT(*) FROM TblChannelConnection WHERE BusinessID = @businessId) AS channels,
       (SELECT COUNT(*) FROM TblSubscription WHERE BusinessID = @businessId) AS subscriptions,
       (SELECT COUNT(*) FROM TblManualPaymentRequest WHERE BusinessID = @businessId) AS paymentRequests,
       (SELECT COUNT(*) FROM TblBillingInvoice WHERE BusinessID = @businessId) AS invoices,
       (SELECT COUNT(*) FROM TblIntegration WHERE BusinessID = @businessId) AS integrations,
       (SELECT COUNT(*) FROM TblLocation WHERE BusinessID = @businessId) AS locations,
       (SELECT COUNT(*) FROM TblReliabilityIncident WHERE BusinessID = @businessId) AS incidents,
       (SELECT COUNT(*) FROM TblAuditEvent WHERE BusinessID = @businessId) AS auditEvents`,
    input(businessId),
  );
  const channelsResult = await runQuery<{
    MaskedPhone: string | null;
    Status: string;
    ExternalAccountKey: string | null;
  }>(
    "SELECT MaskedPhone, Status, ExternalAccountKey FROM TblChannelConnection WHERE BusinessID = @businessId",
    input(businessId),
  );
  return {
    businessId,
    name: business.Name,
    slug: business.Slug,
    status: business.Status,
    counts: countsResult.recordset[0] ?? {},
    channels: channelsResult.recordset.map((c) => ({
      maskedPhone: c.MaskedPhone,
      status: c.Status,
      hasRuntimeSession: Boolean(c.ExternalAccountKey),
    })),
    owners: await loadOwners(businessId, deps),
  };
}

export async function deleteWorkspacePermanently(
  params: { businessId: string; confirmSlug: string; actorUserId: string; force?: boolean },
  deps: Deps = {},
): Promise<WorkspaceDeleteResult> {
  const business = await loadBusiness(params.businessId, deps);
  if (params.confirmSlug.trim() !== business.Slug) {
    throw new ValidationError("تأكيد الحذف غير مطابق: اكتب رابط المساحة (slug) بالضبط");
  }

  const runQuery = deps.runQuery ?? query;
  const channels = await runQuery<{ ExternalAccountKey: string | null }>(
    "SELECT ExternalAccountKey FROM TblChannelConnection WHERE BusinessID = @businessId AND ExternalAccountKey IS NOT NULL",
    input(params.businessId),
  );
  const accountKeys = channels.recordset
    .map((c) => c.ExternalAccountKey)
    .filter((k): k is string => Boolean(k));

  const purge = deps.purge ?? purgeAccount;
  const failures: { accountKey: string; error: string }[] = [];
  let purged = 0;
  for (const accountKey of accountKeys) {
    try {
      const result = await purge(accountKey);
      if (result.complete) {
        purged += 1;
      } else {
        const details = result.failures.length > 0 ? result.failures : ["PURGE_PARTIAL"];
        for (const detail of details) failures.push({ accountKey, error: detail });
      }
    } catch (error) {
      failures.push({
        accountKey,
        error: error instanceof Error ? error.message : "runtime purge failed",
      });
    }
  }
  if (failures.length > 0 && !params.force) {
    throw new ConflictError(
      "تعذر مسح جلسة واتساب وبيانات اعتمادها نهائيًا من الـ runtime، فتوقف الحذف قبل مسح أي بيانات. أصلح الـ runtime أو أكّد الحذف القسري صراحة.",
    );
  }

  const owners = await loadOwners(params.businessId, deps);
  const runTransaction = deps.runTransaction ?? withTransaction;

  try {
    return await runTransaction(async (trx: TransactionClient) => {
    const locked = await trx.query<{ Slug: string }>(
      "SELECT Slug FROM TblBusiness WITH (UPDLOCK, HOLDLOCK) WHERE BusinessID = @businessId",
      input(params.businessId),
    );
    if (!locked.recordset[0]) throw new NotFoundError("مساحة العمل غير موجودة");
    if (locked.recordset[0].Slug !== params.confirmSlug.trim()) {
      throw new ValidationError("تأكيد الحذف غير مطابق: اكتب رابط المساحة (slug) بالضبط");
    }

    // M4 facts self-reference via SupersededByID: chunked DELETEs in
    // arbitrary row order would hit that FK, so unlink first. Guarded so
    // workspace deletion still runs before migration 120 lands.
    await trx.execute(
      `IF OBJECT_ID(N'dbo.TblCustomerFact', N'U') IS NOT NULL
         UPDATE dbo.TblCustomerFact SET SupersededByID = NULL
         WHERE BusinessID = @businessId`,
      input(params.businessId),
    );

    const deletedRows: Record<string, number> = {};
    for (const spec of WORKSPACE_DELETE_SPECS) {
      let tableRows = 0;
      for (;;) {
        const rows = await trx.execute(
          spec.optional
            ? `IF OBJECT_ID(N'dbo.${spec.table}', N'U') IS NOT NULL
               DELETE TOP (${WORKSPACE_DELETE_CHUNK_ROWS}) FROM ${spec.table} WHERE ${spec.where}`
            : `DELETE TOP (${WORKSPACE_DELETE_CHUNK_ROWS}) FROM ${spec.table} WHERE ${spec.where}`,
          input(params.businessId),
        );
        tableRows += rows;
        if (rows < WORKSPACE_DELETE_CHUNK_ROWS) break;
      }
      if (tableRows > 0) deletedRows[spec.table] = tableRows;
    }
    const businessRows = await trx.execute(
      "DELETE FROM TblBusiness WHERE BusinessID = @businessId",
      input(params.businessId),
    );
    deletedRows.TblBusiness = businessRows;

    const ownersDeleted: string[] = [];
    const ownersKept: { userId: string; reason: string }[] = [];
    for (const owner of owners) {
      if (!owner.willBeDeleted) {
        ownersKept.push({ userId: owner.userId, reason: owner.reason });
        continue;
      }
      const userInput = [{ name: "userId", type: sql.UniqueIdentifier, value: owner.userId }];
      await trx.execute("DELETE FROM TblSession WHERE UserID = @userId", userInput);
      await trx.execute("DELETE FROM TblPasswordResetToken WHERE UserID = @userId", userInput);
      // Audit rows by this actor in other workspaces keep the actor FK alive;
      // detach them instead of deleting other tenants' history.
      await trx.execute(
        "UPDATE TblAuditEvent SET ActorUserID = NULL WHERE ActorUserID = @userId",
        userInput,
      );
      await trx.execute("DELETE FROM TblUser WHERE UserID = @userId", userInput);
      ownersDeleted.push(owner.userId);
    }

    const totalDeletedRows = Object.values(deletedRows).reduce((sum, n) => sum + n, 0);
    // BusinessID is null on purpose: the workspace row no longer exists, and
    // the deletion record itself must survive it. Counts and slug only.
    await writeAuditEvent(
      {
        businessId: null,
        actorUserId: params.actorUserId,
        action: "workspace.deleted_permanently",
        entityType: "business",
        entityId: params.businessId,
        metadata: {
          slug: business.Slug,
          totalDeletedRows,
          ownersDeleted: ownersDeleted.length,
          ownersKept: ownersKept.length,
          runtimePurged: purged,
          runtimeFailureDetails: failures.map((f) => f.error),
          runtimeFailures: failures.length,
          forced: params.force === true,
        },
      },
      trx,
    );

    return {
      businessId: params.businessId,
      slug: business.Slug,
      deletedRows,
      totalDeletedRows,
      ownersDeleted,
      ownersKept,
      runtime: { purged, failures, forced: params.force === true },
    };
    }, { requestTimeoutMs: WORKSPACE_DELETE_REQUEST_TIMEOUT_MS });
  } catch (error) {
    if (error instanceof ValidationError || error instanceof NotFoundError) {
      throw error;
    }
    // Safe log only: error name/code, never message content, slug, or ids.
    console.error("[delete-workspace] deletion transaction failed", {
      name: error instanceof Error ? error.name : "unknown",
      code:
        error && typeof error === "object" && "code" in error
          ? String((error as { code: unknown }).code)
          : undefined,
    });
    throw new ConflictError(
      "تعذر حذف المساحة لأن قاعدة البيانات لم تكمل الحذف في الوقت المتاح، فلم يُحذف شيء وبقيت المساحة كما هي. أعد المحاولة بعد قليل، ولو تكرر الخطأ راجع سجلات الخادم.",
    );
  }
}

// Deploy retrigger 2026-12-23: billing-sql gate flake blocked #225 production deploy.
