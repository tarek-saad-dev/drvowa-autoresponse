import { describe, expect, it } from "vitest";

import {
  DISCOUNT_FORM_DEFAULTS,
  discountConfirmationError,
  discountNeedsConfirmation,
  discountRisks,
  type DiscountDraft,
} from "@/modules/pricing/discount-safety";
import {
  classifyAiCostWorkspace,
  summarizeAiCostWorkspaces,
} from "@/modules/ai-cost/workspace-summary";
import {
  isBusinessId,
  pickLastActivity,
  usageEventLabel,
} from "@/modules/billing/admin-customer-detail-view";
import {
  formatCairoDateTime,
  formatDurationAr,
  incidentIssueLabel,
} from "@/components/admin/whatsapp-admin-labels";

const now = new Date("2026-12-23T12:00:00.000Z");
const inDays = (days: number) =>
  new Date(now.getTime() + days * 86_400_000).toISOString();

const safeDraft: DiscountDraft = {
  kind: "PERCENT",
  value: Number(DISCOUNT_FORM_DEFAULTS.value),
  maxRedemptions: Number(DISCOUNT_FORM_DEFAULTS.maxRedemptions),
  planCode: DISCOUNT_FORM_DEFAULTS.planCode,
  billingInterval: DISCOUNT_FORM_DEFAULTS.billingInterval,
  expiresAtUtc: inDays(DISCOUNT_FORM_DEFAULTS.expiryDays),
};

describe("admin discount safety defaults", () => {
  it("never defaults to 70% / 25 uses / all plans", () => {
    expect(Number(DISCOUNT_FORM_DEFAULTS.value)).toBeLessThanOrEqual(10);
    expect(Number(DISCOUNT_FORM_DEFAULTS.maxRedemptions)).toBeLessThanOrEqual(10);
    expect(DISCOUNT_FORM_DEFAULTS.planCode).not.toBe("");
    expect(DISCOUNT_FORM_DEFAULTS.billingInterval).not.toBe("");
    expect(discountRisks(safeDraft, now)).toEqual([]);
    expect(discountNeedsConfirmation(safeDraft, now)).toBe(false);
  });

  it("flags the old dangerous combination on every axis", () => {
    const risks = discountRisks(
      {
        kind: "PERCENT",
        value: 70,
        maxRedemptions: 25,
        planCode: null,
        billingInterval: null,
        expiresAtUtc: null,
      },
      now,
    );
    expect(risks.map((risk) => risk.code)).toEqual([
      "HIGH_PERCENT",
      "ALL_PLANS",
      "ALL_INTERVALS",
      "NO_EXPIRY",
    ]);
    expect(discountConfirmationError(risks)).toContain("تأكيدًا صريحًا");
  });

  it("flags unlimited/many redemptions, high fixed amounts and long expiry", () => {
    const codes = (draft: Partial<DiscountDraft>) =>
      discountRisks({ ...safeDraft, ...draft }, now).map((risk) => risk.code);
    expect(codes({ maxRedemptions: null })).toEqual(["UNLIMITED_REDEMPTIONS"]);
    expect(codes({ maxRedemptions: 500 })).toEqual(["MANY_REDEMPTIONS"]);
    expect(codes({ kind: "FIXED", value: 2000 })).toEqual(["HIGH_FIXED"]);
    expect(codes({ expiresAtUtc: inDays(365) })).toEqual(["LONG_EXPIRY"]);
    // Boundary values stay confirmation-free.
    expect(codes({ value: 30, maxRedemptions: 50, expiresAtUtc: inDays(90) })).toEqual([]);
  });
});

describe("AI cost workspaces vs subscriptions", () => {
  it("classifies subscribed, unsubscribed and unlinked usage", () => {
    expect(
      classifyAiCostWorkspace({ BusinessID: "b1", HasCurrentSubscription: 1 }),
    ).toBe("SUBSCRIBED");
    expect(
      classifyAiCostWorkspace({ BusinessID: "b2", HasCurrentSubscription: 0 }),
    ).toBe("BUSINESS_WITHOUT_SUBSCRIPTION");
    expect(classifyAiCostWorkspace({ BusinessID: null })).toBe("UNLINKED");
  });

  it("counts distinct workspaces, not purpose/model rows", () => {
    const summary = summarizeAiCostWorkspaces([
      { BusinessID: "b1", HasCurrentSubscription: 1 },
      { BusinessID: "b1", HasCurrentSubscription: 1 },
      { BusinessID: "b1", HasCurrentSubscription: 1 },
      { BusinessID: "b2", HasCurrentSubscription: 0 },
      { BusinessID: "b3", HasCurrentSubscription: 0 },
      { BusinessID: null },
      { BusinessID: null },
    ]);
    expect(summary).toEqual({
      distinctWorkspaces: 4,
      subscribed: 1,
      businessWithoutSubscription: 2,
      unlinked: 1,
    });
  });
});

describe("admin customer detail view helpers", () => {
  it("accepts only UUID business ids", () => {
    expect(isBusinessId("123e4567-e89b-12d3-a456-426614174000")).toBe(true);
    expect(isBusinessId("cut-salon")).toBe(false);
    expect(isBusinessId("")).toBe(false);
  });

  it("picks the newest activity with its source", () => {
    const older = new Date("2026-12-20T10:00:00.000Z");
    const newer = new Date("2026-12-23T10:00:00.000Z");
    expect(
      pickLastActivity([
        { at: older, source: "استخدام" },
        { at: null, source: "AI" },
        { at: newer, source: "واتساب" },
      ]),
    ).toEqual({ at: newer, source: "واتساب" });
    expect(pickLastActivity([{ at: null, source: "AI" }])).toBeNull();
  });

  it("labels known usage events in Arabic", () => {
    expect(usageEventLabel("AI_REPLY_GENERATED")).toBe("ردود AI مولّدة");
    expect(usageEventLabel("SOMETHING_ELSE")).toBe("SOMETHING_ELSE");
  });
});

describe("admin WhatsApp Arabic display", () => {
  it("localizes incident codes and keeps unknown codes safe", () => {
    expect(incidentIssueLabel("SOCKET_REVIEW")).toContain("انقطاع الاتصال");
    expect(incidentIssueLabel("WHATEVER")).toBe("حادثة تقنية");
    expect(incidentIssueLabel(null)).toContain("بدون رمز");
  });

  it("renders Cairo time, not raw UTC", () => {
    const label = formatCairoDateTime("2026-12-23T10:00:00.000Z");
    expect(label).toContain("بتوقيت القاهرة");
    expect(label).not.toContain("UTC");
    expect(formatCairoDateTime(null)).toBe("—");
    expect(formatCairoDateTime("not-a-date")).toBe("—");
  });

  it("humanizes durations instead of raw seconds", () => {
    expect(formatDurationAr(45_000)).toBe("45 ثانية");
    expect(formatDurationAr(90 * 60_000)).toBe("1 ساعة و30 دقيقة");
    expect(formatDurationAr(8.6 * 86_400_000)).toContain("يوم");
  });
});
