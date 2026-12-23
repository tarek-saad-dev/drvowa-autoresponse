/**
 * Shared, dependency-free contract for WhatsApp phone-number pairing.
 *
 * Used by the server runtime client, the app API route, and the dashboard
 * component so all three agree on states, validation, and error copy.
 * Never put a pairing code, phone number, account key, or token in an
 * error message produced here.
 */

export type PairingCodeState =
  | "idle"
  | "starting"
  | "code_ready"
  | "awaiting_code"
  | "connected"
  | "expired"
  | "failed";

export type PairingCodeStatus = {
  state: PairingCodeState;
  pairingCode?: string;
  expiresAt?: string;
};

const PAIRING_CODE_STATES: ReadonlySet<string> = new Set([
  "idle",
  "starting",
  "code_ready",
  "awaiting_code",
  "connected",
  "expired",
  "failed",
]);

const PAIRING_CODE_PATTERN = /^[A-Z0-9]{8}$/i;

/**
 * Validate an untrusted pairing status payload (runtime or app API).
 * Returns null for anything malformed. A `code_ready` state without a
 * well-formed code is malformed; `awaiting_code` may omit the code when
 * the caller already holds it. Unknown fields are dropped.
 */
export function parsePairingCodeStatus(value: unknown): PairingCodeStatus | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.state !== "string" || !PAIRING_CODE_STATES.has(record.state)) {
    return null;
  }
  const state = record.state as PairingCodeState;

  let pairingCode: string | undefined;
  if (record.pairingCode !== undefined && record.pairingCode !== null) {
    if (typeof record.pairingCode !== "string" || !PAIRING_CODE_PATTERN.test(record.pairingCode)) {
      return null;
    }
    pairingCode = record.pairingCode.toUpperCase();
  }
  if (state === "code_ready" && !pairingCode) return null;
  // A terminal state must never carry a code that could be shown as valid.
  if (state === "connected" || state === "expired" || state === "failed" || state === "idle") {
    pairingCode = undefined;
  }

  let expiresAt: string | undefined;
  if (typeof record.expiresAt === "string" && Number.isFinite(Date.parse(record.expiresAt))) {
    expiresAt = record.expiresAt;
  }

  return {
    state,
    ...(pairingCode ? { pairingCode } : {}),
    ...(expiresAt ? { expiresAt } : {}),
  };
}

export function formatPairingCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4, 8)}`;
}

export const PAIRING_ERROR_MESSAGES: Record<string, string> = {
  PAIRING_PHONE_INVALID:
    "رقم الهاتف غير صالح. اكتب رقم واتساب كامل بكود الدولة، من غير صفر البداية.",
  PAIRING_ALREADY_REGISTERED:
    "فيه جلسة واتساب مسجلة أصلًا للاتصال ده، فمش محتاج كود ربط. تحقق من حالة الاتصال، ولو عايز تبدأ من جديد افصل الربط الحالي الأول.",
  PAIRING_CODE_EXPIRED: "انتهت صلاحية الكود. اطلب كود جديد وحاول تاني.",
  PAIRING_CODE_FAILED: "تعذر توليد كود الربط. جرّب كود جديد أو استخدم QR.",
  PAIRING_RATE_LIMITED: "محاولات كتير في وقت قصير. استنى شوية قبل ما تطلب كود جديد.",
  RATE_LIMITED: "محاولات كتير في وقت قصير. استنى شوية قبل ما تطلب كود جديد.",
  WHATSAPP_SESSION_CONFLICT:
    "فيه جلسة اتصال تانية بتستخدم الرقم داخل النظام. تواصل مع الدعم لحل التعارض بدون حذف الجلسة.",
  RUNTIME_NOT_CONFIGURED: "ربط واتساب غير متاح مؤقتًا. حاول بعد قليل أو استخدم QR.",
  RUNTIME_TOKEN_MISSING: "ربط واتساب غير متاح مؤقتًا. حاول بعد قليل أو استخدم QR.",
  RUNTIME_TIMEOUT: "خدمة ربط واتساب أخدت وقت أطول من المعتاد. حاول بعد قليل أو استخدم QR.",
  RUNTIME_UNAVAILABLE: "خدمة ربط واتساب غير متاحة حاليًا. حاول بعد قليل أو استخدم QR.",
};

export function pairingErrorMessage(code: string | null | undefined): string {
  return (code && PAIRING_ERROR_MESSAGES[code]) || PAIRING_ERROR_MESSAGES.PAIRING_CODE_FAILED;
}

/** Error codes after which polling again cannot succeed. */
const TERMINAL_PAIRING_ERROR_CODES: ReadonlySet<string> = new Set([
  "PAIRING_PHONE_INVALID",
  "PAIRING_ALREADY_REGISTERED",
  "PAIRING_CODE_EXPIRED",
  "PAIRING_CODE_FAILED",
  "PAIRING_RATE_LIMITED",
  "RATE_LIMITED",
  "WHATSAPP_SESSION_CONFLICT",
]);

export class PairingCodeRequestError extends Error {
  readonly code: string;
  readonly status: number;
  readonly terminal: boolean;

  constructor(code: string, status: number) {
    super(pairingErrorMessage(code));
    this.name = "PairingCodeRequestError";
    this.code = code;
    this.status = status;
    this.terminal = TERMINAL_PAIRING_ERROR_CODES.has(code);
  }
}

/**
 * Map a runtime pairing error to a precise app-level code/status.
 * The runtime message is never forwarded; only its code is classified.
 */
export function mapPairingRuntimeError(
  runtimeCode: string,
  runtimeStatus: number,
): { code: string; status: number } {
  switch (runtimeCode) {
    case "PAIRING_PHONE_INVALID":
    case "INVALID_PHONE_NUMBER":
    case "PHONE_NUMBER_INVALID":
    case "INVALID_PHONE":
      return { code: "PAIRING_PHONE_INVALID", status: 400 };
    case "PAIRING_ALREADY_REGISTERED":
    case "ALREADY_REGISTERED":
    case "SESSION_ALREADY_REGISTERED":
    case "ALREADY_CONNECTED":
      return { code: "PAIRING_ALREADY_REGISTERED", status: 409 };
    case "PAIRING_CODE_EXPIRED":
    case "CODE_EXPIRED":
    case "PAIRING_EXPIRED":
      return { code: "PAIRING_CODE_EXPIRED", status: 410 };
    case "PAIRING_RATE_LIMITED":
    case "RATE_LIMITED":
    case "TOO_MANY_REQUESTS":
    case "TOO_MANY_PAIRING_ATTEMPTS":
      return { code: "PAIRING_RATE_LIMITED", status: 429 };
    case "WHATSAPP_SESSION_CONFLICT":
    case "AUTH_OWNERSHIP_CONFLICT":
    case "ENGINE_OWNERSHIP_CONFLICT":
      return { code: "WHATSAPP_SESSION_CONFLICT", status: 409 };
    case "RUNTIME_NOT_CONFIGURED":
    case "RUNTIME_TOKEN_MISSING":
    case "RUNTIME_UNAVAILABLE":
      return { code: runtimeCode, status: 503 };
    case "RUNTIME_TIMEOUT":
      return { code: runtimeCode, status: 504 };
    case "PAIRING_CODE_FAILED":
    case "PAIRING_FAILED":
    case "CODE_GENERATION_FAILED":
    case "PAIRING_GENERATION_FAILED":
      return { code: "PAIRING_CODE_FAILED", status: 502 };
    default:
      break;
  }
  if (runtimeStatus === 400) return { code: "PAIRING_PHONE_INVALID", status: 400 };
  if (runtimeStatus === 409) return { code: "PAIRING_ALREADY_REGISTERED", status: 409 };
  if (runtimeStatus === 410) return { code: "PAIRING_CODE_EXPIRED", status: 410 };
  if (runtimeStatus === 429) return { code: "PAIRING_RATE_LIMITED", status: 429 };
  return { code: "PAIRING_CODE_FAILED", status: 502 };
}

export type PairingPollOutcome =
  | { kind: "connected" | "expired" | "failed"; status: PairingCodeStatus }
  | { kind: "timeout" }
  | { kind: "aborted" };

export type PairingPollOptions = {
  initial: PairingCodeStatus;
  fetchStatus: () => Promise<PairingCodeStatus>;
  onUpdate?: (status: PairingCodeStatus) => void;
  /** Poll cadence. Default 2s. */
  intervalMs?: number;
  /** How long to wait for a code to appear. Default 60s. */
  startTimeoutMs?: number;
  /** Display window when the server sends no expiresAt. Default 120s. */
  codeWindowMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  signal?: AbortSignal;
  /** Transient status failures tolerated in a row. Default 3. */
  maxConsecutiveErrors?: number;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Poll pairing status until connected/expired/failed, the code's expiry,
 * or the start timeout. Stops promptly when the signal aborts (tab switch
 * or unmount). An expired code is reported as expired even if the server
 * still says awaiting_code, so a stale code is never shown as valid.
 */
export async function runPairingCodePoll(options: PairingPollOptions): Promise<PairingPollOutcome> {
  const intervalMs = options.intervalMs ?? 2_000;
  const startTimeoutMs = options.startTimeoutMs ?? 60_000;
  const codeWindowMs = options.codeWindowMs ?? 120_000;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const maxConsecutiveErrors = options.maxConsecutiveErrors ?? 3;
  const aborted = () => options.signal?.aborted === true;

  const startedAt = now();
  let codeSeenAt: number | null = null;
  let codeExpiresAt: number | null = null;
  let knownCode: string | null = null;

  const evaluate = (status: PairingCodeStatus): PairingPollOutcome | null => {
    if (status.pairingCode && status.pairingCode !== knownCode) {
      knownCode = status.pairingCode;
      codeSeenAt = now();
      codeExpiresAt = null;
    }
    if (status.expiresAt) {
      const parsed = Date.parse(status.expiresAt);
      if (Number.isFinite(parsed)) codeExpiresAt = parsed;
    }
    if (status.state === "connected" || status.state === "expired" || status.state === "failed") {
      options.onUpdate?.(status);
      return { kind: status.state, status };
    }
    const deadline = codeExpiresAt ?? (codeSeenAt !== null ? codeSeenAt + codeWindowMs : null);
    if (knownCode && deadline !== null && now() >= deadline) {
      const expired: PairingCodeStatus = { state: "expired" };
      options.onUpdate?.(expired);
      return { kind: "expired", status: expired };
    }
    options.onUpdate?.(status);
    return null;
  };

  const initialOutcome = evaluate(options.initial);
  if (initialOutcome) return initialOutcome;

  let consecutiveErrors = 0;
  for (;;) {
    if (aborted()) return { kind: "aborted" };
    await sleep(intervalMs);
    if (aborted()) return { kind: "aborted" };

    let status: PairingCodeStatus;
    try {
      status = await options.fetchStatus();
      consecutiveErrors = 0;
    } catch (error) {
      if (aborted()) return { kind: "aborted" };
      if (error instanceof PairingCodeRequestError && error.terminal) throw error;
      consecutiveErrors += 1;
      const deadline = codeExpiresAt ?? (codeSeenAt !== null ? codeSeenAt + codeWindowMs : null);
      if (knownCode && deadline !== null && now() >= deadline) {
        const expired: PairingCodeStatus = { state: "expired" };
        options.onUpdate?.(expired);
        return { kind: "expired", status: expired };
      }
      if (!knownCode && now() - startedAt >= startTimeoutMs) return { kind: "timeout" };
      if (consecutiveErrors > maxConsecutiveErrors) throw error;
      continue;
    }
    if (aborted()) return { kind: "aborted" };

    const outcome = evaluate(status);
    if (outcome) return outcome;
    if (!knownCode && now() - startedAt >= startTimeoutMs) return { kind: "timeout" };
  }
}
