import { z } from "zod";
import { handleApiError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { assertBrandAdminSameOrigin } from "@/lib/security/brand-origin";
import { assertRateLimit } from "@/lib/security/rate-limit";
import { requirePlatformAdmin } from "@/modules/platform-admin/service";
import { updateLiveTestActivation } from "@/modules/channels/live-test-activation";
import { getLiveTestConfig, updateLiveTestConfig } from "@/modules/channels/live-test-config";

export const dynamic = "force-dynamic";
const phoneSchema = z.object({
  phone: z.string().trim().min(1).max(40).nullable(),
  revision: z.number().int().min(0).max(2147483646),
}).strict();
const activationSchema=z.discriminatedUnion("enabled",[
 z.object({enabled:z.literal(true),revision:z.number().int().min(0).max(2147483646),businessId:z.string().uuid(),channelConnectionId:z.string().uuid()}).strict(),
 z.object({enabled:z.literal(false),revision:z.number().int().min(0).max(2147483646)}).strict()
]);
function response(data: Awaited<ReturnType<typeof getLiveTestConfig>>) {
  const res = jsonOk(data);
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}
export async function GET() {
  try {
    await requirePlatformAdmin({ roles: ["SUPER_ADMIN"] });
    return response(await getLiveTestConfig());
  } catch (error) { return handleApiError(error); }
}
export async function PATCH(request: Request) {
  try {
    const admin = await requirePlatformAdmin({ roles: ["SUPER_ADMIN"] });
    assertBrandAdminSameOrigin(request);
    assertRateLimit("live-test-config:" + admin.userId, { limit: 10, windowMs: 60_000 });
    const body=await parseJsonBody(request);
    if(body&&typeof body==="object"&&"enabled" in body){
     const input=activationSchema.parse(body);
     return response(await updateLiveTestActivation({...input,userId:admin.userId}));
    }
    const input = phoneSchema.parse(body);
    return response(await updateLiveTestConfig({ ...input, userId: admin.userId }));
  } catch (error) { return handleApiError(error); }
}
