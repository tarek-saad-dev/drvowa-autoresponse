import { requireApiBusiness } from "@/lib/api/auth-context";
import { handleApiError, jsonOk } from "@/lib/api/http";
import { getEntitlementSnapshot } from "@/modules/billing/entitlements";
import { listUsageEvents } from "@/modules/usage/service";
import { METRIC_DEFINITIONS } from "@/modules/metrics/canonical-metrics";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const queryBusinessId = url.searchParams.get("businessId");
    const limitRaw = url.searchParams.get("limit");
    const limit = limitRaw ? Number(limitRaw) : undefined;
    const { businessId } = await requireApiBusiness({
      businessId: queryBusinessId,
    });
    const [snapshot, events] = await Promise.all([
      getEntitlementSnapshot(businessId),
      listUsageEvents({
        businessId,
        limit:
          limit !== undefined && Number.isFinite(limit) && limit > 0
            ? Math.min(limit, 200)
            : undefined,
      }),
    ]);
    return jsonOk({
      usagePeriod: {
        usagePeriodStartUtc: snapshot.usagePeriod.usagePeriodStartUtc,
        usagePeriodEndUtc: snapshot.usagePeriod.usagePeriodEndUtc,
      },
      summary: {
        aiReplies: snapshot.aiUsed,
        whatsappOutbound: snapshot.whatsappOutboundUsed,
        limits: snapshot.plan
          ? {
              monthlyAiReplies: snapshot.plan.monthlyAiReplies,
              monthlyWhatsAppOutbound: snapshot.plan.monthlyWhatsAppOutbound,
            }
          : null,
      },
      events,
      // Canonical definitions shared with dashboard/Inbox/admin surfaces.
      definitions: {
        aiReplies: METRIC_DEFINITIONS.usageAiReplies,
        whatsappOutbound: METRIC_DEFINITIONS.usageWhatsappOutbound,
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
