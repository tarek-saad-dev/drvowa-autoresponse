import { Suspense } from "react";

import { AdminFinancialDashboard } from "@/components/admin/admin-financial-dashboard";
import { AdminSectionSkeleton } from "@/components/admin/admin-loading-skeleton";
import { BillingLedgerSummary } from "@/components/admin/billing-ledger-summary";
import { getAdminFinancialReport } from "@/modules/billing/admin-financial-report";

export const dynamic = "force-dynamic";

export default async function AdminFinancialsPage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string }>;
}) {
  const params = await searchParams;
  const report = await getAdminFinancialReport({
    months: params.range === "12" ? 12 : 6,
  });
  return (
    <>
      <AdminFinancialDashboard report={report} detail />
      {/* Net-collections ledger belongs below the overview, not above the
          page title; it streams in behind its own skeleton. */}
      <Suspense
        fallback={<AdminSectionSkeleton label="جاري تحميل صافي التحصيل والاستردادات…" />}
      >
        <BillingLedgerSummary />
      </Suspense>
    </>
  );
}
