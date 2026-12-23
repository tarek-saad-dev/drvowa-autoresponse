import { z } from "zod";
import { requireApiBusiness } from "@/lib/api/auth-context";
import { handleApiError, jsonError, jsonOk, parseJsonBody } from "@/lib/api/http";
import { assertRateLimit, RateLimitError } from "@/lib/security/rate-limit";
import {
  mapPairingRuntimeError,
  pairingErrorMessage,
  type PairingCodeStatus,
} from "@/modules/channels/pairing-code";
import {
  getAccountPairingCodeStatus,
  startAccountPairingCode,
  WhatsAppRuntimeError,
} from "@/modules/channels/runtime-client";
import {
  ensureWhatsAppConnection,
  getTrustedAccountKey,
} from "@/modules/channels/whatsapp-service";

const schema = z.object({ phoneNumber: z.string().regex(/^[1-9]\d{6,14}$/) }).strict();

function noStore(response: ReturnType<typeof jsonOk>) {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

function pairingError(code: string, status: number, retryAfterSec?: number) {
  const response = jsonError(pairingErrorMessage(code), status, { code });
  if (retryAfterSec !== undefined) {
    response.headers.set("Retry-After", String(retryAfterSec));
  }
  return noStore(response);
}

function statusResponse(status: PairingCodeStatus) {
  return noStore(
    jsonOk({
      success: true,
      state: status.state,
      ...(status.pairingCode ? { pairingCode: status.pairingCode } : {}),
      ...(status.expiresAt ? { expiresAt: status.expiresAt } : {}),
      ...(status.state === "expired" ? { code: "PAIRING_CODE_EXPIRED" } : {}),
      ...(status.state === "failed" ? { code: "PAIRING_CODE_FAILED" } : {}),
    }),
  );
}

/**
 * Map known pairing failures to precise, safe responses. Runtime messages
 * are never forwarded (they could carry a code or phone number); anything
 * unrecognized falls through to the shared API error handler.
 */
function handlePairingError(error: unknown) {
  if (error instanceof RateLimitError) {
    return pairingError("PAIRING_RATE_LIMITED", 429, error.retryAfterSec);
  }
  if (error instanceof WhatsAppRuntimeError) {
    const mapped = mapPairingRuntimeError(error.code, error.status);
    return pairingError(mapped.code, mapped.status);
  }
  return noStore(handleApiError(error));
}

/**
 * Start a phone-number pairing generation. The runtime requests the code
 * itself once its socket is ready, so this returns the current state
 * immediately (`starting` until the code exists) instead of failing while
 * the runtime is still warming up. The account key is always DB-owned for
 * the authenticated business — never accepted from the browser.
 */
export async function POST(request: Request) {
  try {
    const { businessId } = await requireApiBusiness();
    const parsed = schema.safeParse(await parseJsonBody(request));
    if (!parsed.success) {
      return pairingError("PAIRING_PHONE_INVALID", 400);
    }
    assertRateLimit(`wa-pairing-code:${businessId}`, { limit: 5, windowMs: 5 * 60_000 });
    const connection = await ensureWhatsAppConnection({ businessId });
    const accountKey = connection.externalAccountKey;
    if (!accountKey) {
      return pairingError("PAIRING_CODE_FAILED", 502);
    }
    const status = await startAccountPairingCode(accountKey, parsed.data.phoneNumber);
    return statusResponse(status);
  } catch (error) {
    return handlePairingError(error);
  }
}

/** Current pairing generation state for polling; `idle` when none exists. */
export async function GET() {
  try {
    const { businessId } = await requireApiBusiness();
    // Polling runs every 2s while a generation is live; keep a generous but
    // bounded ceiling per business.
    assertRateLimit(`wa-pairing-code-status:${businessId}`, { limit: 600, windowMs: 5 * 60_000 });
    const accountKey = await getTrustedAccountKey({ businessId });
    if (!accountKey) {
      return statusResponse({ state: "idle" });
    }
    const status = await getAccountPairingCodeStatus(accountKey);
    return statusResponse(status);
  } catch (error) {
    return handlePairingError(error);
  }
}
