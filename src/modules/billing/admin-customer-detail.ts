import { query, sql, type QueryInput } from "@/lib/db";
import {
  isBusinessId,
  pickLastActivity,
  type LastActivity,
} from "@/modules/billing/admin-customer-detail-view";

/**
 * Admin-only, read-only customer detail read model.
 * Aggregates data that already exists (business, owners, current
 * subscription, WhatsApp connections as stored in SQL, 30-day usage,
 * payment summary). It never derives live WhatsApp state — the WhatsApp
 * admin page remains the live-diagnostics surface.
 */

export type AdminCustomerDetail = {
  businessId: string;
  name: string;
  slug: string;
  category: string;
  businessStatus: string;
  joinedAtUtc: Date;
  onboardingCompletedAtUtc: Date | null;
  owners: { name: string; email: string }[];
  subscription: {
    planName: string | null;
    planCode: string | null;
    status: string | null;
    periodStartUtc: Date | null;
    periodEndUtc: Date | null;
    monthlyPrice: number | null;
    currency: string | null;
  } | null;
  whatsapp: {
    channelConnectionId: string;
    displayName: string | null;
    maskedPhone: string | null;
    /** Status as stored in SQL; not a live probe. */
    dbStatus: string;
    isActive: boolean;
    updatedAtUtc: Date;
  }[];
  usage30d: { eventType: string; quantity: number }[];
  aiUsage30d: { requests: number; estimatedUsd: number };
  payments: {
    approvedCount: number;
    approvedEgp: number;
    pendingCount: number;
  };
  lastActivity: LastActivity | null;
};

type BusinessRow = {
  BusinessID: string;
  Name: string;
  Slug: string;
  Category: string;
  BusinessStatus: string;
  JoinedAtUtc: Date;
  OnboardingCompletedAtUtc: Date | null;
  OwnersJson: string | null;
  PlanName: string | null;
  PlanCode: string | null;
  SubscriptionStatus: string | null;
  PeriodStartUtc: Date | null;
  PeriodEndUtc: Date | null;
  MonthlyPriceAmount: number | null;
  CurrencyCode: string | null;
};

export async function getAdminCustomerDetail(
  businessId: string,
): Promise<AdminCustomerDetail | null> {
  if (!isBusinessId(businessId)) return null;
  const inputs: QueryInput[] = [
    { name: "businessId", type: sql.UniqueIdentifier, value: businessId },
  ];

  const business = await query<BusinessRow>(
    `SELECT b.BusinessID, b.Name, b.Slug, b.Category,
        b.Status AS BusinessStatus, b.CreatedAtUtc AS JoinedAtUtc,
        b.OnboardingCompletedAtUtc,
        (SELECT u.FullName AS name, u.Email AS email
           FROM TblBusinessMember m JOIN TblUser u ON u.UserID = m.UserID
          WHERE m.BusinessID = b.BusinessID AND m.Role = N'OWNER'
            AND m.Status = N'ACTIVE' AND u.Status = N'ACTIVE'
          ORDER BY u.Email FOR JSON PATH) AS OwnersJson,
        p.DisplayName AS PlanName, p.Code AS PlanCode,
        s.Status AS SubscriptionStatus, s.PeriodStartUtc, s.PeriodEndUtc,
        p.MonthlyPriceAmount, p.CurrencyCode
       FROM TblBusiness b
       OUTER APPLY (
         SELECT TOP (1) s.Status, s.PeriodStartUtc, s.PeriodEndUtc, s.PlanID
           FROM TblSubscription s
          WHERE s.BusinessID = b.BusinessID
          ORDER BY
            CASE WHEN s.Status IN (N'ACTIVE', N'TRIALING', N'PAST_DUE') THEN 0 ELSE 1 END,
            s.CreatedAtUtc DESC, s.SubscriptionID DESC
       ) s
       LEFT JOIN TblPlan p ON p.PlanID = s.PlanID
      WHERE b.BusinessID = @businessId`,
    inputs,
  );
  const row = business.recordset[0];
  if (!row) return null;

  const [whatsapp, usage, aiUsage, payments] = await Promise.all([
    query<{
      ChannelConnectionID: string;
      DisplayName: string | null;
      MaskedPhone: string | null;
      Status: string;
      IsActive: boolean;
      UpdatedAtUtc: Date;
    }>(
      `SELECT ChannelConnectionID, DisplayName, MaskedPhone, Status,
              IsActive, UpdatedAtUtc
         FROM TblChannelConnection
        WHERE BusinessID = @businessId
          AND Channel = N'WHATSAPP' AND Provider = N'BAILEYS'
        ORDER BY UpdatedAtUtc DESC`,
      inputs,
    ),
    query<{ EventType: string; Quantity: number; LastAtUtc: Date | null }>(
      `SELECT EventType, SUM(Quantity) AS Quantity, MAX(OccurredAtUtc) AS LastAtUtc
         FROM TblUsageEvent
        WHERE BusinessID = @businessId
          AND OccurredAtUtc >= DATEADD(DAY, -30, SYSUTCDATETIME())
        GROUP BY EventType
        ORDER BY Quantity DESC`,
      inputs,
    ),
    query<{
      Requests: number;
      EstimatedUsd: number | null;
      LastAtUtc: Date | null;
    }>(
      `SELECT COUNT(*) AS Requests,
              SUM(COALESCE(CostEstimateUsd, CONVERT(DECIMAL(19,9), 0))) AS EstimatedUsd,
              MAX(StartedAtUtc) AS LastAtUtc
         FROM dbo.TblAiProviderUsage
        WHERE BusinessID = @businessId
          AND StartedAtUtc >= DATEADD(DAY, -30, SYSUTCDATETIME())`,
      inputs,
    ),
    query<{
      ApprovedCount: number;
      ApprovedEgp: number | null;
      PendingCount: number;
    }>(
      `SELECT
         COUNT(CASE WHEN Status = N'APPROVED' THEN 1 END) AS ApprovedCount,
         COALESCE(SUM(CASE WHEN Status = N'APPROVED' AND CurrencyCode = N'EGP'
           THEN Amount ELSE 0 END), 0) AS ApprovedEgp,
         COUNT(CASE WHEN Status = N'PENDING' THEN 1 END) AS PendingCount
       FROM TblManualPaymentRequest
      WHERE BusinessID = @businessId`,
      inputs,
    ),
  ]);

  const whatsappRows = whatsapp.recordset.map((connection) => ({
    channelConnectionId: String(connection.ChannelConnectionID),
    displayName: connection.DisplayName,
    maskedPhone: connection.MaskedPhone,
    dbStatus: connection.Status,
    isActive: Boolean(connection.IsActive),
    updatedAtUtc: new Date(connection.UpdatedAtUtc),
  }));

  const lastUsageAt = usage.recordset.reduce<Date | null>((latest, entry) => {
    if (!entry.LastAtUtc) return latest;
    const at = new Date(entry.LastAtUtc);
    return !latest || at > latest ? at : latest;
  }, null);
  const ai = aiUsage.recordset[0];
  const pay = payments.recordset[0];

  return {
    businessId: String(row.BusinessID),
    name: row.Name,
    slug: row.Slug,
    category: row.Category,
    businessStatus: row.BusinessStatus,
    joinedAtUtc: new Date(row.JoinedAtUtc),
    onboardingCompletedAtUtc: row.OnboardingCompletedAtUtc
      ? new Date(row.OnboardingCompletedAtUtc)
      : null,
    owners: row.OwnersJson
      ? (JSON.parse(row.OwnersJson) as { name: string; email: string }[])
      : [],
    subscription: row.SubscriptionStatus
      ? {
          planName: row.PlanName,
          planCode: row.PlanCode,
          status: row.SubscriptionStatus,
          periodStartUtc: row.PeriodStartUtc ? new Date(row.PeriodStartUtc) : null,
          periodEndUtc: row.PeriodEndUtc ? new Date(row.PeriodEndUtc) : null,
          monthlyPrice:
            row.MonthlyPriceAmount == null ? null : Number(row.MonthlyPriceAmount),
          currency: row.CurrencyCode,
        }
      : null,
    whatsapp: whatsappRows,
    usage30d: usage.recordset.map((entry) => ({
      eventType: entry.EventType,
      quantity: Number(entry.Quantity),
    })),
    aiUsage30d: {
      requests: Number(ai?.Requests ?? 0),
      estimatedUsd: Number(ai?.EstimatedUsd ?? 0),
    },
    payments: {
      approvedCount: Number(pay?.ApprovedCount ?? 0),
      approvedEgp: Number(pay?.ApprovedEgp ?? 0),
      pendingCount: Number(pay?.PendingCount ?? 0),
    },
    lastActivity: pickLastActivity([
      { at: lastUsageAt, source: "آخر حدث استخدام مسجل" },
      {
        at: ai?.LastAtUtc ? new Date(ai.LastAtUtc) : null,
        source: "آخر طلب AI مسجل",
      },
      ...whatsappRows.map((connection) => ({
        at: connection.updatedAtUtc,
        source: "آخر تحديث لحالة اتصال واتساب",
      })),
    ]),
  };
}
