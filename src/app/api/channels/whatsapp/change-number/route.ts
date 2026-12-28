import { z } from "zod";

import { requireApiBusiness } from "@/lib/api/auth-context";
import { handleApiError, jsonError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { assertRateLimit } from "@/lib/security/rate-limit";
import {
  changeWhatsAppNumber,
  ChangeNumberError,
} from "@/modules/channels/change-number";

const schema = z
  .object({
    phoneNumber: z.string().min(1).max(30),
    confirm: z.boolean(),
    cancelInProgress: z.boolean().optional(),
    rollback: z.boolean().optional(),
  })
  .strict();

function noStore<T extends ReturnType<typeof jsonOk>>(response: T): T {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/**
 * Change the linked WhatsApp number. Owner-only (enforced server-side in
 * the service), explicit confirmation required, account key always
 * DB-owned for the authenticated business — never accepted from the browser.
 */
export async function POST(request: Request) {
  try {
    const { user, businessId } = await requireApiBusiness();
    assertRateLimit(`wa-change-number:${businessId}`, {
      limit: 5,
      windowMs: 15 * 60_000,
    });
    const parsed = schema.safeParse(await parseJsonBody(request));
    if (!parsed.success) {
      return noStore(
        jsonError("رقم الهاتف غير صالح. اكتب الرقم الدولي كاملًا بكود الدولة.", 400, {
          code: "CHANGE_NUMBER_INVALID",
        }),
      );
    }
    const result = await changeWhatsAppNumber({
      businessId,
      userId: user.userId,
      phoneNumber: parsed.data.phoneNumber,
      confirm: parsed.data.confirm,
      cancelInProgress: parsed.data.cancelInProgress,
      rollback: parsed.data.rollback,
    });
    return noStore(
      jsonOk({
        uiState: result.uiState,
        connection: { maskedPhone: result.maskedPhone },
        previousMaskedPhone: result.previousMaskedPhone,
        previousPhone: result.previousPhone,
        pairing: result.pairing,
        pairingWarning: result.pairingWarning,
      }),
    );
  } catch (error) {
    if (error instanceof ChangeNumberError) {
      return noStore(
        jsonError(error.message, error.status, {
          code: error.code,
          uiState: error.uiState,
          previousMaskedPhone: error.previousMaskedPhone,
          previousPhone: error.previousPhone,
        }),
      );
    }
    return noStore(handleApiError(error));
  }
}
