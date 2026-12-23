import { requireApiBusiness } from "@/lib/api/auth-context";
import { handleApiError, jsonOk } from "@/lib/api/http";
import {
  listOwnerGapQueue,
  serializeGapCluster,
  serializeGapDraft,
} from "@/modules/ai/knowledge-gap-service";

/**
 * M5 owner gap queue: ranked clusters + pending knowledge drafts.
 * Reading the queue also refreshes draft proposals for repeated
 * clusters (idempotent upsert; decided drafts are never resurrected).
 */
export async function GET(request: Request) {
  try {
    const { businessId } = await requireApiBusiness();
    const rawDays = Number(new URL(request.url).searchParams.get("days") ?? 7);
    const days = Number.isFinite(rawDays)
      ? Math.min(90, Math.max(1, Math.trunc(rawDays)))
      : 7;
    const queue = await listOwnerGapQueue({ businessId, days });
    return jsonOk({
      days,
      eventCount: queue.eventCount,
      clusters: queue.clusters.map(serializeGapCluster),
      drafts: queue.drafts.map(serializeGapDraft),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
