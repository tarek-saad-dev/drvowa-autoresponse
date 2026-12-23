import { z } from "zod";

import { BUSINESS_ROLES } from "@/constants/roles";
import { requireApiBusiness } from "@/lib/api/auth-context";
import { handleApiError, jsonOk } from "@/lib/api/http";
import { ValidationError } from "@/lib/tenancy/errors";
import { requireBusinessRole } from "@/lib/tenancy/require-role";
import {
  importWorkspaceSnapshot,
  parseWorkspaceSnapshot,
  previewWorkspaceSnapshot,
} from "@/modules/workspace-snapshot/service";

const MAX_BODY_BYTES = 25 * 1024 * 1024; // snapshots can carry conversations

const requestSchema = z.object({
  businessId: z.string().uuid().optional(),
  action: z.enum(["preview", "apply"]),
  mode: z.enum(["replace", "merge"]).default("merge"),
  snapshot: z.unknown(),
});

/**
 * POST /api/workspace-snapshot/import
 * Owner-only. action=preview validates + counts without writing;
 * action=apply imports inside one transaction (replace|merge).
 */
export async function POST(request: Request) {
  try {
    const contentLength = request.headers.get("content-length");
    if (contentLength && Number(contentLength) > MAX_BODY_BYTES) {
      throw new ValidationError("حجم ملف النسخة أكبر من الحد المسموح (25MB).");
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ValidationError("الملف ليس JSON صالحًا.");
    }
    const input = requestSchema.parse(body);

    const { user, businessId } = await requireApiBusiness({
      businessId: input.businessId,
    });
    await requireBusinessRole(user.userId, businessId, [BUSINESS_ROLES.OWNER]);

    const snapshot = parseWorkspaceSnapshot(input.snapshot);

    if (input.action === "preview") {
      return jsonOk({ preview: previewWorkspaceSnapshot(snapshot) });
    }

    const result = await importWorkspaceSnapshot({
      businessId,
      actorUserId: user.userId,
      snapshot,
      mode: input.mode,
    });
    return jsonOk({ result });
  } catch (error) {
    return handleApiError(error);
  }
}
