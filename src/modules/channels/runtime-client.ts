/**
 * Server-only HTTP client for the DRVOWA multi-account WhatsApp runtime.
 * Never expose DRVOWA_RUNTIME_TOKEN to the browser.
 */

import {
  parsePairingCodeStatus,
  type PairingCodeStatus,
} from "./pairing-code";

export type { PairingCodeState, PairingCodeStatus } from "./pairing-code";

/** Safe inbound delivery counters from the managed WhatsApp runtime (no tokens/paths). */
export type RuntimeInboundDelivery = {
  /** V6 reports this flag; older V7 snapshots omit it (unknown, not stopped). */
  running?: boolean;
  /** V6 and V7 expose different delivery counters. Treat absent metrics as unknown. */
  pending?: number;
  delivered?: number;
  failed?: number;
  quarantined?: number;
  inFlight?: boolean;
  lastDeliveryAt?: string | null;
  lastErrorCode?: string | null;
};

/** Safe Baileys capture counters (no phone/accountKey/body). */
export type RuntimeInboundCapture = {
  rawUpsert: number;
  captured: number;
  unresolvedLid: number;
  decryptFailed: number;
  emptyContent: number;
  quarantined: number;
  pendingLid: number;
  listening: boolean;
  lastEventAt: string | null;
  lastPlaintextInboundAt?: string | null;
  lastDecryptFailureAt?: string | null;
  distinctDecryptFailureMessageIds?: number;
  messageAbsentFromNodeCount?: number;
  activeFailureStreak?: number;
  activeFailureDistinctIds?: number;
  failureEpisodeStartedAt?: string | null;
};

/** Normalized crypto health (V6 + V7). */
export type RuntimeCryptoHealth = {
  status: string;
  plaintextInboundCount: number;
  decryptFailureCount: number;
  messageAbsentFromNodeCount: number;
  lastPlaintextInboundAt: string | null;
  lastDecryptFailureAt: string | null;
  distinctDecryptFailureMessageIds?: number;
  activeFailureStreak?: number;
  activeFailureDistinctIds?: number;
  failureEpisodeStartedAt?: string | null;
  cryptoHealth?: string;
};

export type RuntimeAccountStatus = {
  accountKey: string;
  state: string;
  ready: boolean;
  qrAvailable: boolean;
  lastConnectedAt: string | null;
  lastDisconnectAt: string | null;
  lastDisconnectCode: number | null;
  lastErrorCode: string | null;
  reconnectAttempts: number;
  /** Bot WhatsApp identity when session is open (for Message-yourself mirrors). */
  linkedPhone?: string | null;
  linkedJid?: string | null;
  linkedDestination?: string | null;
  runtimeEngine?: "BAILEYS_V6" | "BAILEYS_V7";
  cryptoHealth?: RuntimeCryptoHealth | null;
  deliveryEvidence?: unknown;
  peerCryptoHealth?: unknown;
  socketRecovery?: unknown;
  incidentMonitor?: unknown;
  compatibilityStatus?: string | null;
  compatibilityReason?: string | null;
  recommendedRuntimeEngine?: "BAILEYS_V6" | "BAILEYS_V7" | null;
  /** Present on current whatsapp-bot managed status; may be absent on older runtimes. */
  inboundDelivery?: RuntimeInboundDelivery | null;
  inboundCapture?: RuntimeInboundCapture | null;
};

export class WhatsAppRuntimeError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, options: { status: number; code: string }) {
    super(message);
    this.name = "WhatsAppRuntimeError";
    this.status = options.status;
    this.code = options.code;
  }
}

function getBaseUrl(): string {
  const base = process.env.WHATSAPP_RUNTIME_BASE_URL?.trim();
  if (!base) {
    throw new WhatsAppRuntimeError("WhatsApp runtime is not configured", {
      status: 503,
      code: "RUNTIME_NOT_CONFIGURED",
    });
  }
  return base.replace(/\/+$/, "");
}

function getToken(): string {
  const token = process.env.DRVOWA_RUNTIME_TOKEN?.trim();
  if (!token) {
    throw new WhatsAppRuntimeError("WhatsApp runtime token is not configured", {
      status: 503,
      code: "RUNTIME_TOKEN_MISSING",
    });
  }
  return token;
}

function sanitizeRuntimeMessage(message: string): string {
  return message
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/token[=:]\s*\S+/gi, "token=[REDACTED]");
}

async function runtimeFetch<T>(
  method: string,
  path: string,
  init?: { timeoutMs?: number; body?: unknown },
): Promise<T> {
  const baseUrl = getBaseUrl();
  const token = getToken();
  const timeoutMs = init?.timeoutMs ?? 8_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
      cache: "no-store",
    });

    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }

    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const errorMessage =
      typeof record.error === "string"
        ? sanitizeRuntimeMessage(record.error)
        : `WhatsApp runtime request failed (${response.status})`;
    const errorCode =
      typeof record.code === "string" ? record.code : `RUNTIME_HTTP_${response.status}`;

    if (!response.ok) {
      throw new WhatsAppRuntimeError(errorMessage, {
        status: response.status,
        code: errorCode,
      });
    }

    return body as T;
  } catch (error) {
    if (error instanceof WhatsAppRuntimeError) {
      throw error;
    }
    if (error instanceof Error && error.name === "AbortError") {
      throw new WhatsAppRuntimeError("WhatsApp runtime timed out", {
        status: 504,
        code: "RUNTIME_TIMEOUT",
      });
    }
    throw new WhatsAppRuntimeError("WhatsApp runtime unavailable", {
      status: 503,
      code: "RUNTIME_UNAVAILABLE",
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function startAccount(
  accountKey: string,
  options?: { runtimeEngine?: "BAILEYS_V6" | "BAILEYS_V7"; rePair?: boolean },
): Promise<RuntimeAccountStatus> {
  const result = await runtimeFetch<{ status: RuntimeAccountStatus }>(
    "POST",
    `/api/accounts/${encodeURIComponent(accountKey)}/start`,
    {
      // V7 may need to stop an old worker and wait for a fresh IPC handshake.
      timeoutMs: 45_000,
      body: {
        runtimeEngine: options?.runtimeEngine === "BAILEYS_V7" ? "BAILEYS_V7" : "BAILEYS_V6",
        rePair: options?.rePair === true,
      },
    },
  );
  return result.status;
}

export async function stopAccount(
  accountKey: string,
): Promise<RuntimeAccountStatus> {
  const result = await runtimeFetch<{ status: RuntimeAccountStatus }>(
    "POST",
    `/api/accounts/${encodeURIComponent(accountKey)}/stop`,
  );
  return result.status;
}

export async function unlinkAccount(accountKey:string):Promise<RuntimeAccountStatus> {
  const result=await runtimeFetch<{status:RuntimeAccountStatus}>("POST",`/api/accounts/${encodeURIComponent(accountKey)}/unlink`,{timeoutMs:45_000});
  return result.status;
}

export type RuntimePurgeResult = {
  existed: boolean;
  complete: boolean;
  failures: string[];
};

/**
 * Permanently purge a runtime account: live session, V6+V7 credential
 * directories and the registry entry. Idempotent — a missing account
 * returns existed:false, complete:true. Partial failure returns HTTP 207
 * (still response.ok) with complete:false and a failures list, so callers
 * must check `complete`, not just the HTTP status.
 */
export async function purgeAccount(accountKey: string): Promise<RuntimePurgeResult> {
  const body = await runtimeFetch<Record<string, unknown>>(
    "POST",
    `/api/accounts/${encodeURIComponent(accountKey)}/purge`,
    { timeoutMs: 45_000 },
  );
  const record =
    body && typeof body === "object"
      ? ((body.result ?? body.purge ?? body) as Record<string, unknown>)
      : {};
  const rawFailures = Array.isArray(record.failures) ? record.failures : [];
  const failures = rawFailures.slice(0, 20).map((failure) => {
    if (typeof failure === "string") return sanitizeRuntimeMessage(failure);
    if (failure && typeof failure === "object") {
      const f = failure as Record<string, unknown>;
      const step = typeof f.step === "string" ? f.step : typeof f.code === "string" ? f.code : "purge";
      const detail =
        typeof f.error === "string" ? f.error : typeof f.message === "string" ? f.message : "";
      return sanitizeRuntimeMessage(detail ? `${step}: ${detail}` : step);
    }
    return "purge failure";
  });
  return {
    existed: record.existed !== false,
    complete: record.complete === true && failures.length === 0,
    failures,
  };
}

export async function getAccountStatus(
  accountKey: string,
): Promise<RuntimeAccountStatus> {
  const result = await runtimeFetch<{ status: RuntimeAccountStatus }>(
    "GET",
    `/api/accounts/${encodeURIComponent(accountKey)}/status`,
  );
  return result.status;
}

/**
 * Phone-number pairing generation contract with the runtime:
 * POST starts a generation and returns immediately with the current state
 * (the code is requested by the runtime at the first QR event, so it may
 * not exist yet); GET returns the current state, or `idle` when no
 * generation exists. Errors are rethrown with a generic message so a
 * pairing code, phone number, or secret from a runtime payload can never
 * reach logs or the browser — only the error code/status are preserved.
 */
async function pairingCodeRequest(
  method: "POST" | "GET",
  accountKey: string,
  phoneNumber?: string,
): Promise<PairingCodeStatus> {
  let result: unknown;
  try {
    result = await runtimeFetch<unknown>(
      method,
      `/api/accounts/${encodeURIComponent(accountKey)}/pairing-code`,
      method === "POST"
        ? { body: { phoneNumber }, timeoutMs: 10_000 }
        : { timeoutMs: 5_000 },
    );
  } catch (error) {
    if (error instanceof WhatsAppRuntimeError) {
      throw new WhatsAppRuntimeError("WhatsApp pairing request failed", {
        status: error.status,
        code: error.code,
      });
    }
    throw error;
  }
  const record =
    result && typeof result === "object" ? (result as Record<string, unknown>) : {};
  if (record.success === false) {
    throw new WhatsAppRuntimeError("WhatsApp pairing request failed", {
      status: 502,
      code: typeof record.code === "string" ? record.code : "PAIRING_CODE_FAILED",
    });
  }
  const status = parsePairingCodeStatus(result);
  if (!status) {
    throw new WhatsAppRuntimeError("WhatsApp pairing request failed", {
      status: 502,
      code: "PAIRING_CODE_FAILED",
    });
  }
  return status;
}

export async function startAccountPairingCode(
  accountKey: string,
  phoneNumber: string,
): Promise<PairingCodeStatus> {
  return pairingCodeRequest("POST", accountKey, phoneNumber);
}

export async function getAccountPairingCodeStatus(
  accountKey: string,
): Promise<PairingCodeStatus> {
  return pairingCodeRequest("GET", accountKey);
}

export async function getAccountQr(accountKey: string): Promise<{
  accountKey: string;
  qr: string | null;
  qrAvailable: boolean;
}> {
  return runtimeFetch(
    "GET",
    `/api/accounts/${encodeURIComponent(accountKey)}/qr`,
    { timeoutMs: 5_000 },
  );
}

export type OutboundDeliveryEvidence = "DELIVERED" | "UNCONFIRMED" | "UNKNOWN";
export async function getAccountDeliveryEvidence(accountKey:string, ids:string[]):Promise<Map<string,OutboundDeliveryEvidence>> {
  const result=await runtimeFetch<{records?:Array<{id:string;status:OutboundDeliveryEvidence}>}>("POST",
    `/api/accounts/${encodeURIComponent(accountKey)}/delivery-evidence`, {body:{ids:ids.slice(0,50)},timeoutMs:3500});
  const allowed=new Set(ids);
  return new Map((Array.isArray(result?.records)?result.records:[]).filter(r=>allowed.has(r.id)&&["DELIVERED","UNCONFIRMED","UNKNOWN"].includes(r.status)).map(r=>[r.id,r.status]));
}

export type RuntimeSendResult = {
  success: boolean;
  status?: string;
  messageId?: string | null;
  phone?: string;
  error?: string;
  code?: string;
  originalMessageId?: string | null;
};

async function runtimeFetchWithBody<T>(
  method: string,
  path: string,
  body: unknown,
  init?: { timeoutMs?: number },
): Promise<T> {
  const baseUrl = getBaseUrl();
  const token = getToken();
  const timeoutMs = init?.timeoutMs ?? 8_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      cache: "no-store",
    });

    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }

    const record =
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)
        : {};

    if (!response.ok) {
      const errorMessage =
        typeof record.error === "string"
          ? sanitizeRuntimeMessage(record.error)
          : `WhatsApp runtime request failed (${response.status})`;
      const errorCode =
        typeof record.code === "string"
          ? record.code
          : `RUNTIME_HTTP_${response.status}`;
      throw new WhatsAppRuntimeError(errorMessage, {
        status: response.status,
        code: errorCode,
      });
    }

    return parsed as T;
  } catch (error) {
    if (error instanceof WhatsAppRuntimeError) {
      throw error;
    }
    if (error instanceof Error && error.name === "AbortError") {
      throw new WhatsAppRuntimeError("WhatsApp runtime timed out", {
        status: 504,
        code: "RUNTIME_TIMEOUT",
      });
    }
    throw new WhatsAppRuntimeError("WhatsApp runtime unavailable", {
      status: 503,
      code: "RUNTIME_UNAVAILABLE",
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Send a text message via managed WhatsApp account.
 * Requires a stable idempotencyKey (AI jobs use ai:<jobId>).
 * Server-only — never expose DRVOWA_RUNTIME_TOKEN to the browser.
 */
export async function sendAccountMessage(params: {
  accountKey: string;
  phone: string;
  message: string;
  idempotencyKey: string;
  timeoutMs?: number;
}): Promise<RuntimeSendResult> {
  if (!params.idempotencyKey.trim()) {
    throw new WhatsAppRuntimeError("idempotencyKey is required", {
      status: 400,
      code: "IDEMPOTENCY_KEY_REQUIRED",
    });
  }

  const result = await runtimeFetchWithBody<RuntimeSendResult>(
    "POST",
    `/api/accounts/${encodeURIComponent(params.accountKey)}/send`,
    {
      phone: params.phone,
      message: params.message,
      idempotencyKey: params.idempotencyKey,
    },
    { timeoutMs: params.timeoutMs ?? 10_000 },
  );

  const status = typeof result.status === "string"
    ? result.status.toLowerCase()
    : "";

  // Normalize duplicate ack into a success shape with original messageId.
  if (status === "duplicate") {
    const original =
      result.originalMessageId
      ?? result.messageId
      ?? null;
    return {
      ...result,
      success: true,
      status: "duplicate",
      messageId: original,
      originalMessageId: original,
    };
  }

  if (status === "sent" && result.messageId) {
    return {
      ...result,
      success: true,
      status: "sent",
    };
  }

  return result;
}
