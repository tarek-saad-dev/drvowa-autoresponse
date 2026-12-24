/**
 * Why AI-cost "workspaces" can outnumber subscriptions — pure classifier.
 *
 * The AI usage ledger records every provider call, including calls made
 * before/without a subscription (onboarding discovery, employee preview)
 * and calls not tied to a business at all. The subscriptions page counts
 * current businesses and their current subscription. Rows in the cost
 * report are additionally grouped by purpose + model, so row count is
 * never a workspace count. This helper makes the distinction explicit
 * instead of leaving two unexplained numbers side by side.
 */

export type AiCostWorkspaceKind =
  | "SUBSCRIBED"
  | "BUSINESS_WITHOUT_SUBSCRIPTION"
  | "UNLINKED";

export type AiCostWorkspaceRow = {
  BusinessID: string | null;
  BusinessStatus?: string | null;
  HasCurrentSubscription?: boolean | number | null;
};

export function classifyAiCostWorkspace(
  row: AiCostWorkspaceRow,
): AiCostWorkspaceKind {
  if (!row.BusinessID) return "UNLINKED";
  return row.HasCurrentSubscription
    ? "SUBSCRIBED"
    : "BUSINESS_WITHOUT_SUBSCRIPTION";
}

export const AI_COST_WORKSPACE_LABELS: Record<AiCostWorkspaceKind, string> = {
  SUBSCRIBED: "نشاط باشتراك حالي",
  BUSINESS_WITHOUT_SUBSCRIPTION: "نشاط بلا اشتراك سارٍ",
  UNLINKED: "غير مرتبط بنشاط",
};

export type AiCostWorkspaceSummary = {
  /** Distinct businesses (plus one bucket for unlinked usage, if any). */
  distinctWorkspaces: number;
  subscribed: number;
  businessWithoutSubscription: number;
  unlinked: number;
};

export function summarizeAiCostWorkspaces(
  rows: AiCostWorkspaceRow[],
): AiCostWorkspaceSummary {
  const kinds = new Map<string, AiCostWorkspaceKind>();
  for (const row of rows) {
    const key = row.BusinessID ?? "__unlinked__";
    if (!kinds.has(key)) kinds.set(key, classifyAiCostWorkspace(row));
  }
  const summary: AiCostWorkspaceSummary = {
    distinctWorkspaces: kinds.size,
    subscribed: 0,
    businessWithoutSubscription: 0,
    unlinked: 0,
  };
  for (const kind of kinds.values()) {
    if (kind === "SUBSCRIBED") summary.subscribed += 1;
    else if (kind === "BUSINESS_WITHOUT_SUBSCRIPTION") {
      summary.businessWithoutSubscription += 1;
    } else summary.unlinked += 1;
  }
  return summary;
}
