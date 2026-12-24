/**
 * Safe-by-default guardrails for admin-created discount codes.
 *
 * Pure module (no DB / server imports) so the admin form and the API route
 * share exactly one definition of "conservative default" and "risky value".
 *
 * Policy:
 * - The form must NOT open pre-filled with a deep, wide, long-lived offer
 *   (the old defaults were 70% / 25 uses / all plans / no expiry).
 * - Risky combinations stay possible for a deliberate campaign, but only
 *   with an explicit confirmation that the server also enforces, so the
 *   check cannot be bypassed by calling the API directly.
 */

export type DiscountKind = "PERCENT" | "FIXED";

export type DiscountDraft = {
  kind: DiscountKind;
  value: number;
  maxRedemptions: number | null;
  planCode: string | null;
  billingInterval: string | null;
  expiresAtUtc: string | null;
};

/** Conservative form defaults: small, narrow, short-lived. */
export const DISCOUNT_FORM_DEFAULTS = {
  kind: "PERCENT" as DiscountKind,
  value: "10",
  maxRedemptions: "10",
  // Narrowest scope by default; widening to every plan is a deliberate act.
  planCode: "STARTER",
  billingInterval: "MONTHLY",
  /** Default lifetime applied by the form when it first renders. */
  expiryDays: 30,
} as const;

/** Above these, a code needs explicit admin confirmation (UI + server). */
export const DISCOUNT_RISK_THRESHOLDS = {
  percentValue: 30,
  fixedValueEgp: 500,
  maxRedemptions: 50,
  expiryDays: 90,
} as const;

/** Hard ceilings that confirmation can never override. */
export const DISCOUNT_HARD_LIMITS = {
  percentValue: 90,
  fixedValueEgp: 100_000,
  maxRedemptions: 100_000,
} as const;

export type DiscountRisk = {
  code:
    | "HIGH_PERCENT"
    | "HIGH_FIXED"
    | "UNLIMITED_REDEMPTIONS"
    | "MANY_REDEMPTIONS"
    | "ALL_PLANS"
    | "ALL_INTERVALS"
    | "NO_EXPIRY"
    | "LONG_EXPIRY";
  message: string;
};

/**
 * Lists every reason a draft is "risky". An empty list means the draft is
 * within conservative bounds and needs no extra confirmation.
 */
export function discountRisks(
  draft: DiscountDraft,
  now: Date = new Date(),
): DiscountRisk[] {
  const risks: DiscountRisk[] = [];

  if (draft.kind === "PERCENT" && draft.value > DISCOUNT_RISK_THRESHOLDS.percentValue) {
    risks.push({
      code: "HIGH_PERCENT",
      message: `نسبة الخصم ${draft.value}% أعلى من ${DISCOUNT_RISK_THRESHOLDS.percentValue}%`,
    });
  }
  if (draft.kind === "FIXED" && draft.value > DISCOUNT_RISK_THRESHOLDS.fixedValueEgp) {
    risks.push({
      code: "HIGH_FIXED",
      message: `مبلغ الخصم ${draft.value} جنيه أعلى من ${DISCOUNT_RISK_THRESHOLDS.fixedValueEgp} جنيه`,
    });
  }
  if (draft.maxRedemptions === null) {
    risks.push({
      code: "UNLIMITED_REDEMPTIONS",
      message: "عدد الاستخدامات بدون حد إجمالي",
    });
  } else if (draft.maxRedemptions > DISCOUNT_RISK_THRESHOLDS.maxRedemptions) {
    risks.push({
      code: "MANY_REDEMPTIONS",
      message: `عدد الاستخدامات ${draft.maxRedemptions} أعلى من ${DISCOUNT_RISK_THRESHOLDS.maxRedemptions}`,
    });
  }
  if (!draft.planCode) {
    risks.push({ code: "ALL_PLANS", message: "الكود يعمل على كل الباقات" });
  }
  if (!draft.billingInterval) {
    risks.push({
      code: "ALL_INTERVALS",
      message: "الكود يعمل على الاشتراك الشهري والسنوي معًا",
    });
  }
  if (!draft.expiresAtUtc) {
    risks.push({ code: "NO_EXPIRY", message: "الكود بدون تاريخ انتهاء" });
  } else {
    const expiresMs = Date.parse(draft.expiresAtUtc);
    const maxMs = now.getTime() + DISCOUNT_RISK_THRESHOLDS.expiryDays * 86_400_000;
    if (Number.isFinite(expiresMs) && expiresMs > maxMs) {
      risks.push({
        code: "LONG_EXPIRY",
        message: `صلاحية الكود أطول من ${DISCOUNT_RISK_THRESHOLDS.expiryDays} يومًا`,
      });
    }
  }

  return risks;
}

export function discountNeedsConfirmation(
  draft: DiscountDraft,
  now: Date = new Date(),
): boolean {
  return discountRisks(draft, now).length > 0;
}

/** Arabic server-side rejection text naming every unconfirmed risk. */
export function discountConfirmationError(risks: DiscountRisk[]): string {
  return (
    "الكود فيه قيم خطرة تحتاج تأكيدًا صريحًا من الأدمن: " +
    risks.map((risk) => risk.message).join("؛ ") +
    ". راجع القيم، أو فعّل تأكيد القيم الخطرة لو ده مقصود."
  );
}
