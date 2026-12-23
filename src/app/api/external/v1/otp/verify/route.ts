import { z } from "zod";
import { normalizeUuid } from "@/lib/ids/uuid";

import { handleApiError, jsonError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { ForbiddenError } from "@/lib/tenancy/errors";
import { authenticateExternalIntegration } from "@/modules/integrations/service";
import { allowsOtpPurpose, OWNER_CONTACT_OTP_PURPOSE, OWNER_RESET_OTP_PURPOSE, isOwnerOtpPurpose } from "@/modules/integrations/otp-scope";
import { OtpApiError, verifyExternalOtp } from "@/modules/otp/service";

export const runtime = "nodejs";

const schema = z.object({
  challengeId: z.string().uuid(),
  phone: z.string().trim().min(8).max(32),
  purpose: z.enum(["CUT_CLUB_SIGNUP", "SIGNUP", "LOGIN", "PHONE_CHANGE", OWNER_CONTACT_OTP_PURPOSE, OWNER_RESET_OTP_PURPOSE]),
  code: z.string().regex(/^\d{6}$/),
}).strict();

export async function POST(request: Request) {
  try {
    const integration = await authenticateExternalIntegration(request.headers.get("authorization"), "otp");
    const body = schema.parse(await parseJsonBody(request));
    if (!allowsOtpPurpose(integration.type, body.purpose)) throw new ForbiddenError("OTP purpose not permitted");
    const result = await verifyExternalOtp({ integration, ...body });
    return jsonOk(isOwnerOtpPurpose(body.purpose) ? { ...result, challengeId: normalizeUuid(body.challengeId) } : result);
  } catch (error) {
    if (error instanceof OtpApiError) return jsonError(error.message, error.status, { code: error.code });
    return handleApiError(error);
  }
}
