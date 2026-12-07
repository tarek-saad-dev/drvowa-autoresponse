import { z } from "zod";
import { handleApiError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { assertBrandAdminSameOrigin } from "@/lib/security/brand-origin";
import { assertRateLimit } from "@/lib/security/rate-limit";
import { requirePlatformAdmin } from "@/modules/platform-admin/service";
import { previewOwnershipTransfer, commitOwnershipTransfer } from "@/modules/platform-admin/ownership-transfer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fields = {
  sourceEmail: z.string().trim().email().max(320),
  destinationEmail: z.string().trim().email().max(320),
  reason: z.string().trim().min(5).max(1000),
  rollback: z.boolean().optional(),
};
const schema = z.discriminatedUnion("action", [
  z.object({ ...fields, action: z.literal("preview") }).strict(),
  z.object({ ...fields, action: z.literal("commit"), operationId: z.string().uuid(),
    issuedAt: z.number().int().positive(), snapshotVersion: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    adminPassword: z.string().min(1).max(1024), customerAuthorizationConfirmed: z.literal(true) }).strict(),
]);

export async function POST(request: Request, context: { params: Promise<{ businessId: string }> }) {
  try {
    const admin = await requirePlatformAdmin({ roles: ["SUPER_ADMIN"] });
    assertBrandAdminSameOrigin(request);
    const businessId = z.string().uuid().parse((await context.params).businessId);
    const body = schema.parse(await parseJsonBody(request));
    assertRateLimit("ownership-transfer:" + body.action + ":" + admin.userId, { limit: 10, windowMs: 15 * 60 * 1000 });
    if (body.action === "commit") {
      assertRateLimit("ownership-transfer:business:" + businessId.toLowerCase(), { limit: 5, windowMs: 15 * 60 * 1000 });
    }
    const common = { businessId, actorUserId: admin.userId, sessionId: admin.sessionId,
      sourceEmail: body.sourceEmail, destinationEmail: body.destinationEmail, reason: body.reason, rollback: body.rollback };
    const result = body.action === "preview" ? await previewOwnershipTransfer(common) :
      await commitOwnershipTransfer({ ...common, operationId: body.operationId, issuedAt: body.issuedAt,
        snapshotVersion: body.snapshotVersion, adminPassword: body.adminPassword,
        customerAuthorizationConfirmed: body.customerAuthorizationConfirmed });
    const response = jsonOk(result);
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (error) { return handleApiError(error); }
}
