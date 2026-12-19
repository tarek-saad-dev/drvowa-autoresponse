import { z } from "zod";
import { handleApiError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { assertBrandAdminSameOrigin } from "@/lib/security/brand-origin";
import { assertRateLimit } from "@/lib/security/rate-limit";
import { ConflictError, ValidationError } from "@/lib/tenancy/errors";
import { requirePlatformAdmin } from "@/modules/platform-admin/service";
import { getLiveTestConfig } from "@/modules/channels/live-test-config";
import { getChannelConnection } from "@/modules/channels/repository";
import { getAccountStatus } from "@/modules/channels/runtime-client";
import { getChannelAiSettingByConnection } from "@/modules/ai/settings-repository";
import { evaluateLiveTestPreflight, type LiveTestPreflightState } from "@/modules/channels/live-test-preflight-policy";

export const dynamic = "force-dynamic";
const schema = z.object({
  businessId: z.string().uuid(),
  channelConnectionId: z.string().uuid(),
  revision: z.number().int().nonnegative().max(2147483647),
}).strict();

function result(state: LiveTestPreflightState) {
  const res = jsonOk({ state, checkedAt: new Date().toISOString(), operational: false });
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

/** Read-only identity check; never sends, starts, unlinks or enables an account. */
export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdmin({ roles: ["SUPER_ADMIN"] });
    assertBrandAdminSameOrigin(request);
    assertRateLimit("live-test-preflight:" + admin.userId, { limit: 6, windowMs: 60_000 });
    const input = schema.parse(await parseJsonBody(request));
    const config = await getLiveTestConfig();
    if (config.revision !== input.revision) throw new ConflictError("الإعدادات اتغيرت. حدّث الصفحة.");
    if (!config.phone) return result("NOT_CONFIGURED");
    const connection = await getChannelConnection(input);
    if (!connection || connection.channel !== "WHATSAPP" || connection.provider !== "BAILEYS") {
      throw new ValidationError("اختار حساب واتساب صحيح.");
    }
    if (!connection.isActive || connection.status !== "ACTIVE" || !connection.externalAccountKey) {
      return result("NOT_CONNECTED");
    }
    const [runtime, ai] = await Promise.all([
      getAccountStatus(connection.externalAccountKey),
      getChannelAiSettingByConnection(input),
    ]);
    if (runtime.accountKey !== connection.externalAccountKey) throw new ConflictError("تعذر التحقق من هوية الجلسة.");
    const latest = await getLiveTestConfig();
    if (latest.revision !== input.revision) throw new ConflictError("الإعدادات اتغيرت. حدّث الصفحة.");
    return result(evaluateLiveTestPreflight({
      configuredPhone: config.phone,
      ready: runtime.ready,
      state: runtime.state,
      linkedPhone: runtime.linkedPhone,
      autoReplyEnabled: ai?.autoReplyEnabled === true,
    }));
  } catch (error) { return handleApiError(error); }
}
