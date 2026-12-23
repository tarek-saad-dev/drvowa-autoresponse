import { BUSINESS_ROLES } from "@/constants/roles";
import { requireApiBusiness } from "@/lib/api/auth-context";
import { handleApiError } from "@/lib/api/http";
import { requireBusinessRole } from "@/lib/tenancy/require-role";
import { exportWorkspaceSnapshot } from "@/modules/workspace-snapshot/service";

/**
 * GET /api/workspace-snapshot/export?include=contacts,conversations
 * Owner-only download of the workspace learning-data snapshot (JSON).
 * Contacts/conversations are excluded unless explicitly requested.
 */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const { user, businessId } = await requireApiBusiness({
      businessId: url.searchParams.get("businessId"),
    });
    await requireBusinessRole(user.userId, businessId, [BUSINESS_ROLES.OWNER]);

    const includeParam = (url.searchParams.get("include") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const include = {
      contacts: includeParam.includes("contacts"),
      conversations: includeParam.includes("conversations"),
    };

    const snapshot = await exportWorkspaceSnapshot({
      businessId,
      actorUserId: user.userId,
      include,
    });

    const stamp = snapshot.exportedAtUtc.slice(0, 10);
    return new Response(JSON.stringify(snapshot, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="drvo-workspace-snapshot-${snapshot.business.slug}-${stamp}.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
