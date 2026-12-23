import { z } from "zod";
import { handleApiError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { requirePlatformAdmin } from "@/modules/platform-admin/service";
import {
  deleteWorkspacePermanently,
  previewWorkspaceDeletion,
} from "@/modules/platform-admin/delete-workspace";

const deleteSchema = z
  .object({
    confirmSlug: z.string().trim().min(1).max(200),
    force: z.boolean().optional(),
  })
  .strict();

/** Deletion preview: counts, channels and owner fate. SUPER_ADMIN only. */
export async function GET(
  _request: Request,
  context: { params: Promise<{ businessId: string }> },
) {
  try {
    await requirePlatformAdmin({ roles: ["SUPER_ADMIN"] });
    const { businessId } = await context.params;
    const id = z.string().uuid().parse(businessId);
    return jsonOk(await previewWorkspaceDeletion(id));
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * Permanent, irreversible workspace deletion. Requires typing the exact
 * workspace slug. Runtime purge (session + credentials + registry) runs first; partial/network failure aborts unless force=true.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ businessId: string }> },
) {
  try {
    const admin = await requirePlatformAdmin({ roles: ["SUPER_ADMIN"] });
    const { businessId } = await context.params;
    const id = z.string().uuid().parse(businessId);
    const body = deleteSchema.parse(await parseJsonBody(request));
    return jsonOk(
      await deleteWorkspacePermanently({
        businessId: id,
        confirmSlug: body.confirmSlug,
        force: body.force === true,
        actorUserId: admin.userId,
      }),
    );
  } catch (error) {
    return handleApiError(error);
  }
}
