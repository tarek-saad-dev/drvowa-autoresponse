import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({
  query: db.query,
  sql: new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === "NVarChar" || prop === "Decimal") return () => "type";
        return "type";
      },
    },
  ),
  isMissingObjectError: () => false,
  isUniqueViolationError: () => false,
  withTransaction: vi.fn(),
}));

import {
  getCanonicalBusinessMetrics,
  mapCanonicalMetricsRow,
  needsReplyCountSql,
  openEscalationsCountSql,
  usageCounterSql,
  METRIC_DEFINITIONS,
} from "@/modules/metrics/canonical-metrics";
import { NEEDS_REPLY_PREDICATE_SQL } from "@/modules/messaging/inbox-review-sql";
import { listAdminSubscriptions } from "@/modules/billing/admin-subscriptions";
import { countReviewConversationsForBusiness } from "@/modules/messaging/repository";
import { countOpenEscalations } from "@/modules/escalations/service";
import { formatResponseSeconds } from "@/components/dashboard/pulse/pulse-overview";
import {
  USAGE_EVENT_AI_REPLY,
  USAGE_EVENT_WHATSAPP_OUTBOUND,
} from "@/modules/billing/period";

const businessId = "11111111-1111-4111-8111-111111111111";
// One shared truth every surface must report for this business.
const TRUTH = { needsReply: 7, openEscalations: 3, aiUsage: 43, waUsage: 1194 };

function mockSurfaces() {
  db.query.mockImplementation(async (statement: string) => {
    if (statement.includes("AS NeedsReplyConversations")
      && statement.includes("ResponseSampleSize")) {
      return {
        recordset: [{
          NeedsReplyConversations: TRUTH.needsReply,
          OpenEscalations: TRUTH.openEscalations,
          UsageAiReplies: TRUTH.aiUsage,
          UsageWhatsappOutbound: TRUTH.waUsage,
          PeriodAiRepliesSent: 22,
          PeriodAiConversations: 18,
          PeriodWhatsappOutboundSent: 30,
          ResponseSampleSize: 20,
          ResponseAverageSeconds: 95.5,
          ResponseMedianSeconds: 42,
        }],
      };
    }
    if (statement.includes("WITH Subscriptions AS")) {
      return {
        recordset: [{
          BusinessID: businessId,
          Name: "CUT Salon",
          Slug: "cut-salon",
          OwnerEmailsJson: "[]",
          BusinessStatus: "ACTIVE",
          JoinedAtUtc: new Date("2026-09-23T00:00:00Z"),
          PlanName: "Unlimited",
          PlanCode: "PRIVATE_UNLIMITED",
          SubscriptionStatus: "ACTIVE",
          PeriodStartUtc: null,
          PeriodEndUtc: null,
          MonthlyPriceAmount: null,
          CurrencyCode: null,
          NeedsReplyConversations: TRUTH.needsReply,
          OpenEscalations: TRUTH.openEscalations,
          UsageAiReplies: TRUTH.aiUsage,
          UsageWhatsappOutbound: TRUTH.waUsage,
          TotalCount: 1,
        }],
      };
    }
    if (statement.includes("AS ReviewCount")) {
      return { recordset: [{ ReviewCount: TRUTH.needsReply }] };
    }
    if (statement.includes("AS OpenCount")) {
      return { recordset: [{ OpenCount: TRUTH.openEscalations }] };
    }
    throw new Error("Unrecognized SQL: " + statement.slice(0, 100));
  });
}

describe("canonical metrics cross-surface consistency", () => {
  beforeEach(() => {
    db.query.mockReset();
    mockSurfaces();
  });

  it("dashboard, Inbox counts and admin report identical numbers", async () => {
    const canonical = await getCanonicalBusinessMetrics({
      businessId,
      periodStart: new Date("2026-11-30T22:00:00Z"),
      periodEnd: new Date("2026-12-31T22:00:00Z"),
      now: new Date("2026-12-22T12:00:00Z"),
    });
    const admin = await listAdminSubscriptions({});
    const inboxReview = await countReviewConversationsForBusiness({ businessId });
    const inboxFollowUp = await countOpenEscalations(businessId);

    expect(canonical.needsReplyConversations).toBe(TRUTH.needsReply);
    expect(canonical.openEscalations).toBe(TRUTH.openEscalations);
    expect(canonical.usage.aiReplies).toBe(TRUTH.aiUsage);
    expect(canonical.usage.whatsappOutbound).toBe(TRUTH.waUsage);
    expect(admin.items[0].needsReplyConversations).toBe(canonical.needsReplyConversations);
    expect(admin.items[0].openEscalations).toBe(canonical.openEscalations);
    expect(admin.items[0].usageAiReplies).toBe(canonical.usage.aiReplies);
    expect(admin.items[0].usageWhatsappOutbound).toBe(canonical.usage.whatsappOutbound);
    expect(inboxReview).toBe(canonical.needsReplyConversations);
    expect(inboxFollowUp).toBe(canonical.openEscalations);
  });

  it("every surface embeds the identical shared SQL fragments", async () => {
    await getCanonicalBusinessMetrics({
      businessId,
      periodStart: new Date("2026-12-01T00:00:00Z"),
      periodEnd: new Date("2027-01-01T00:00:00Z"),
      now: new Date("2026-12-22T12:00:00Z"),
    });
    await listAdminSubscriptions({});
    await countReviewConversationsForBusiness({ businessId });
    await countOpenEscalations(businessId);

    const statements = (db.query.mock.calls as [string][]).map(([s]) => s);
    const [canonicalSql, adminSql, inboxReviewSql, inboxFollowUpSql] = statements;

    // Needs-reply: canonical + admin embed the shared count fragment;
    // Inbox embeds the shared predicate it is built from.
    expect(canonicalSql).toContain(needsReplyCountSql("@businessId"));
    expect(adminSql).toContain(needsReplyCountSql("Subscriptions.BusinessID"));
    expect(inboxReviewSql).toContain(NEEDS_REPLY_PREDICATE_SQL);
    expect(needsReplyCountSql("@businessId")).toContain(NEEDS_REPLY_PREDICATE_SQL);

    // Open escalations: distinct conversations everywhere.
    expect(canonicalSql).toContain(openEscalationsCountSql("@businessId"));
    expect(adminSql).toContain(openEscalationsCountSql("Subscriptions.BusinessID"));
    expect(inboxFollowUpSql).toContain(openEscalationsCountSql("@businessId"));
    expect(openEscalationsCountSql("@businessId")).toContain("COUNT(DISTINCT e.ConversationID)");

    // Usage: the billing counter fragment, same event types + period param.
    for (const sqlText of [canonicalSql, adminSql]) {
      expect(sqlText).toContain("TblUsagePeriodCounter");
      expect(sqlText).toContain(USAGE_EVENT_AI_REPLY);
      expect(sqlText).toContain(USAGE_EVENT_WHATSAPP_OUTBOUND);
    }
    expect(canonicalSql).toContain(
      usageCounterSql("@businessId", USAGE_EVENT_AI_REPLY, "@usagePeriodStartUtc"),
    );

    // Live queue fragments carry no period filter (stuck cases stay visible).
    expect(needsReplyCountSql("@businessId")).not.toContain("@periodStart");
    expect(openEscalationsCountSql("@businessId")).not.toContain("@periodStart");
  });

  it("period activity and response time are separate from billing usage", async () => {
    const canonical = await getCanonicalBusinessMetrics({
      businessId,
      periodStart: new Date("2026-11-30T22:00:00Z"),
      periodEnd: new Date("2026-12-31T22:00:00Z"),
      now: new Date("2026-12-22T12:00:00Z"),
    });
    // 22 stored AI replies in period vs 43 billing-counter usage: both
    // shown, labelled differently, never conflated.
    expect(canonical.periodActivity.aiRepliesSent).toBe(22);
    expect(canonical.usage.aiReplies).toBe(43);
    expect(canonical.usage.periodStartUtc.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(canonical.responseTime).toEqual({
      sampleSize: 20,
      averageSeconds: 95.5,
      medianSeconds: 42,
    });
    const sqlText = (db.query.mock.calls as [string][])[0][0];
    expect(sqlText).toContain("PERCENTILE_CONT(0.5)");
    expect(sqlText).toContain("job.Status = N'SENT'");
    expect(sqlText).toContain("triggerMsg.ReceivedAtUtc");
  });

  it("empty response-time sample maps to nulls, definitions are documented", () => {
    const mapped = mapCanonicalMetricsRow(undefined, {
      usagePeriodStartUtc: new Date("2026-12-01T00:00:00Z"),
      usagePeriodEndUtc: new Date("2027-01-01T00:00:00Z"),
    });
    expect(mapped.responseTime).toEqual({
      sampleSize: 0,
      averageSeconds: null,
      medianSeconds: null,
    });
    expect(METRIC_DEFINITIONS.needsReplyConversations).toMatch(/no period filter/);
    expect(METRIC_DEFINITIONS.usageWhatsappOutbound).toMatch(/campaign\/OTP/);
  });

  it("formats response seconds for the dashboard card", () => {
    expect(formatResponseSeconds(null)).toBe("—");
    expect(formatResponseSeconds(42)).toBe("42 ثانية");
    expect(formatResponseSeconds(95.5)).toBe("1.6 دقيقة");
    expect(formatResponseSeconds(3600)).toBe("60 دقيقة");
  });
});
