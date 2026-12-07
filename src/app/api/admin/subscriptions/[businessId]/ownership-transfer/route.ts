import { z } from "zod";
import { handleApiError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { assertBrandAdminSameOrigin } from "@/lib/security/brand-origin";
import { assertRateLimit } from "@/lib/security/rate-limit";
import { requirePlatformAdmin } from "@/modules/platform-admin/service";
import { requestOwnershipTransfer, commitOwnershipTransfer, verifyTransferAdminPassword } from "@/modules/platform-admin/ownership-transfer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fields = {
  sourceEmail: z.string().trim().email().max(320),
  destinationEmail: z.string().trim().email().max(320),
  reason: z.string().trim().min(5).max(1000),
  rollback: z.boolean().optional(),
  adminPassword: z.string().min(1).max(1024),
};
const schema = z.discriminatedUnion("action", [
  z.object({ ...fields, action: z.literal("request") }).strict(),
  z.object({ ...fields, action: z.literal("commit"), operationId: z.string().uuid(),
    issuedAt: z.number().int().positive(), sourceCode: z.string().trim().regex(/^[A-Za-z0-9_-]{43}$/),
    destinationCode: z.string().trim().regex(/^[A-Za-z0-9_-]{43}$/) }).strict(),
]);

export async function POST(request: Request, context: { params: Promise<{ businessId: string }> }) {
  try {
    const admin = await requirePlatformAdmin({ roles: ["SUPER_ADMIN"] });
    assertBrandAdminSameOrigin(request);
    const businessId = z.string().uuid().parse((await context.params).businessId);
    const body = schema.parse(await parseJsonBody(request));
    assertRateLimit("ownership-transfer:admin:" + admin.userId, { limit: 10, windowMs: 15 * 60 * 1000 });
    if (body.action === "request") {
      assertRateLimit("ownership-transfer:business:" + businessId.toLowerCase(), { limit: 3, windowMs: 15 * 60 * 1000 });
    }
    await verifyTransferAdminPassword(admin.userId, body.adminPassword);
    const common = { businessId, actorUserId: admin.userId, sessionId: admin.sessionId,
      sourceEmail: body.sourceEmail, destinationEmail: body.destinationEmail, reason: body.reason, rollback: body.rollback };
    const result = body.action === "request" ? await requestOwnershipTransfer(common) :
      await commitOwnershipTransfer({ ...common, operationId: body.operationId, issuedAt: body.issuedAt,
        sourceCode: body.sourceCode, destinationCode: body.destinationCode });
    const response = jsonOk(result);
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (error) { return handleApiError(error); }
}
