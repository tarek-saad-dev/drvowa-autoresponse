import { z } from "zod";
import { requireApiBusiness } from "@/lib/api/auth-context";
import { handleApiError, jsonError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { assertRateLimit } from "@/lib/security/rate-limit";
import { getTrustedAccountKey } from "@/modules/channels/whatsapp-service";
import { requestAccountPairingCode } from "@/modules/channels/runtime-client";

const schema = z.object({ phoneNumber: z.string().regex(/^[1-9]\d{6,14}$/) }).strict();

export async function POST(request: Request) {
  try {
    const { businessId } = await requireApiBusiness();
    assertRateLimit(`wa-pairing-code:${businessId}`, { limit: 5, windowMs: 5 * 60_000 });
    const { phoneNumber } = schema.parse(await parseJsonBody(request));
    const accountKey = await getTrustedAccountKey({ businessId });
    if (!accountKey) {
      return jsonError("ابدأ ربط واتساب أولاً.", 409, { code: "PAIRING_NOT_READY" });
    }
    // Never accept an account key from the browser, and never start/reset a
    // socket here. The runtime permits requests only on an unregistered socket.
    const pairingCode = await requestAccountPairingCode(accountKey, phoneNumber);
    const response = jsonOk({ pairingCode });
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (error) {
    const response = handleApiError(error);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
}
