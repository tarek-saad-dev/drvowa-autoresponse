import { z } from "zod";
import { handleApiError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { requirePlatformAdmin } from "@/modules/platform-admin/service";
import { setWorkspaceOwnerPassword } from "@/modules/platform-admin/set-owner-password";

const schema = z.object({
  password: z.string().min(8).max(200),
  confirmPassword: z.string().min(8).max(200),
  reason: z.string().trim().min(1).max(1000),
}).strict();

export async function POST(request: Request, context: { params: Promise<{ businessId: string }> }) {
  try {
    const admin = await requirePlatformAdmin({ roles: ["SUPER_ADMIN"] });
    const { businessId } = await context.params;
    const id = z.string().uuid().parse(businessId);
    const body = schema.parse(await parseJsonBody(request));
    return jsonOk(await setWorkspaceOwnerPassword({ businessId: id, actorUserId: admin.userId, ...body }));
  } catch (error) {
    return handleApiError(error);
  }
}
