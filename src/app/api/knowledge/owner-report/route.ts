import { requireApiBusiness } from "@/lib/api/auth-context";
import { handleApiError, jsonOk } from "@/lib/api/http";
import { requireBusinessRole } from "@/lib/tenancy/require-role";
import { serializeOwnerWeeklyReport } from "@/modules/ai/owner-report";
import { generateOwnerWeeklyReport } from "@/modules/ai/owner-report-service";

/**
 * M5/M6 weekly owner report — generation only. Nothing is sent from
 * here; the owner reads it in the dashboard when they choose.
 */
export async function GET() {
  try {
    const { user, businessId } = await requireApiBusiness();
    await requireBusinessRole(user.userId, businessId, ["OWNER", "ADMIN"]);
    const report = await generateOwnerWeeklyReport({ businessId });
    return jsonOk({ report: serializeOwnerWeeklyReport(report) });
  } catch (error) {
    return handleApiError(error);
  }
}
