/**
 * Owner-only WhatsApp number change.
 *
 * The ChannelConnection row (and therefore conversations, knowledge and the
 * employee) is kept; only the runtime session for its DB-owned accountKey is
 * unlinked/purged and a fresh pairing is started for the new number. The
 * full old/new numbers are never written to audit metadata or logs — only
 * display masks. `previousPhone` is returned to the authenticated owner
 * alone (when the runtime reported it) so the UI can prefill a rollback;
 * it is never persisted by this module.
 */
import { writeAuditEvent } from "@/modules/audit/service";
import { requireBusinessRole } from "@/lib/tenancy/require-role";
import type { ChannelConnection } from "@/types/domain";

import { maskWhatsAppPhoneForDisplay } from "./phone-mask";
import * as repo from "./repository";
import {
  getAccountStatus,
  purgeAccount,
  startAccount,
  startAccountPairingCode,
  unlinkAccount,
  WhatsAppRuntimeError,
  type PairingCodeStatus,
  type RuntimeAccountStatus,
  type RuntimePurgeResult,
} from "./runtime-client";
import { ensureWhatsAppConnection, type WhatsAppUiState } from "./whatsapp-service";

export type ChangeNumberErrorCode =
  | "CHANGE_NUMBER_INVALID"
  | "CHANGE_NUMBER_CONFIRM_REQUIRED"
  | "CHANGE_NUMBER_OWNER_ONLY"
  | "CHANGE_NUMBER_SAME"
  | "CHANGE_NUMBER_IN_USE"
  | "CHANGE_NUMBER_PAIRING_IN_PROGRESS"
  | "CHANGE_NUMBER_IN_PROGRESS"
  | "CHANGE_NUMBER_SEND_BUSY"
  | "CHANGE_NUMBER_RUNTIME_UNAVAILABLE"
  | "CHANGE_NUMBER_PURGE_FAILED"
  | "CHANGE_NUMBER_PAIRING_FAILED";

export class ChangeNumberError extends Error {
  readonly code: ChangeNumberErrorCode;
  readonly status: number;
  readonly previousMaskedPhone: string | null;
  readonly previousPhone: string | null;
  readonly uiState: WhatsAppUiState | null;

  constructor(
    code: ChangeNumberErrorCode,
    status: number,
    message: string,
    extra?: {
      previousMaskedPhone?: string | null;
      previousPhone?: string | null;
      uiState?: WhatsAppUiState | null;
    },
  ) {
    super(message);
    this.name = "ChangeNumberError";
    this.code = code;
    this.status = status;
    this.previousMaskedPhone = extra?.previousMaskedPhone ?? null;
    this.previousPhone = extra?.previousPhone ?? null;
    this.uiState = extra?.uiState ?? null;
  }
}

export type ChangeNumberResult = {
  uiState: WhatsAppUiState;
  maskedPhone: string;
  previousMaskedPhone: string | null;
  previousPhone: string | null;
  pairing: PairingCodeStatus | null;
  /** Set when the pairing code could not be generated; QR remains available. */
  pairingWarning: string | null;
};

type OtherConnection = Pick<
  ChannelConnection,
  "businessId" | "maskedPhone" | "externalAccountKey" | "isActive" | "status"
>;

export type ChangeNumberDeps = {
  requireOwner: (userId: string, businessId: string) => Promise<unknown>;
  ensureConnection: (businessId: string) => Promise<ChannelConnection>;
  listOtherConnections: (businessId: string) => Promise<OtherConnection[]>;
  getStatus: (accountKey: string) => Promise<RuntimeAccountStatus>;
  unlink: (accountKey: string) => Promise<RuntimeAccountStatus>;
  purge: (accountKey: string) => Promise<RuntimePurgeResult>;
  start: (
    accountKey: string,
    options: { runtimeEngine: "BAILEYS_V6" | "BAILEYS_V7"; rePair: boolean },
  ) => Promise<RuntimeAccountStatus>;
  startPairingCode: (accountKey: string, phone: string) => Promise<PairingCodeStatus>;
  updateConnection: (params: {
    businessId: string;
    channelConnectionId: string;
    maskedPhone: string;
  }) => Promise<unknown>;
  audit: (params: {
    businessId: string;
    actorUserId: string;
    action: string;
    entityId: string;
    metadata: Record<string, unknown>;
  }) => Promise<unknown>;
};

const defaultDeps: ChangeNumberDeps = {
  requireOwner: (userId, businessId) => requireBusinessRole(userId, businessId, ["OWNER"]),
  ensureConnection: (businessId) => ensureWhatsAppConnection({ businessId }),
  listOtherConnections: async (businessId) =>
    (await repo.listAllWhatsAppConnections()).filter((c) => c.businessId !== businessId),
  getStatus: getAccountStatus,
  unlink: unlinkAccount,
  purge: purgeAccount,
  start: startAccount,
  startPairingCode: startAccountPairingCode,
  updateConnection: ({ businessId, channelConnectionId, maskedPhone }) =>
    repo.updateChannelConnection({
      businessId,
      channelConnectionId,
      maskedPhone,
      status: "PENDING",
      isActive: false,
    }),
  audit: ({ businessId, actorUserId, action, entityId, metadata }) =>
    writeAuditEvent({
      businessId,
      actorUserId,
      action,
      entityType: "ChannelConnection",
      entityId,
      metadata,
    }),
};

/** International format only: optional +, spaces/dashes, or a 00 prefix. */
export function normalizeChangePhone(value: string): string | null {
  let digits = value.trim().replace(/[\s()-]/g, "").replace(/^\+/, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  return /^[1-9]\d{6,14}$/.test(digits) ? digits : null;
}

export function maskChangePhone(phone: string): string {
  return maskWhatsAppPhoneForDisplay(phone) ?? `***${phone.slice(-3)}`;
}

const PAIRING_IN_PROGRESS_STATES = new Set(["STARTING", "CONNECTING", "QR_REQUIRED"]);

/** One in-flight change per business in this process (single-VPS deployment). */
const inFlight = new Set<string>();

function mapUiState(state: string): WhatsAppUiState {
  switch (state) {
    case "READY": return "READY";
    case "QR_REQUIRED": return "QR_REQUIRED";
    case "STARTING": return "STARTING";
    case "CONNECTING": return "CONNECTING";
    case "LOGGED_OUT": return "LOGGED_OUT";
    case "DISCONNECTED": return "DISCONNECTED";
    case "ERROR": return "ERROR";
    case "STOPPED": return "NOT_CONNECTED";
    default: return "CONNECTING";
  }
}

function digitsOf(value: string | null | undefined): string | null {
  if (!value) return null;
  const digits = value.replace(/\D/g, "");
  return digits.length >= 7 ? digits : null;
}

export async function changeWhatsAppNumber(
  params: {
    businessId: string;
    userId: string;
    phoneNumber: string;
    confirm: boolean;
    /** Explicitly cancel a pairing that is already in progress. */
    cancelInProgress?: boolean;
    rollback?: boolean;
  },
  deps: ChangeNumberDeps = defaultDeps,
): Promise<ChangeNumberResult> {
  const phone = normalizeChangePhone(params.phoneNumber ?? "");
  if (!phone) {
    throw new ChangeNumberError(
      "CHANGE_NUMBER_INVALID", 400,
      "رقم الهاتف غير صالح. اكتب الرقم الدولي كاملًا بكود الدولة، من غير صفر البداية.",
    );
  }
  if (params.confirm !== true) {
    throw new ChangeNumberError(
      "CHANGE_NUMBER_CONFIRM_REQUIRED", 400,
      "لازم تأكد تغيير الرقم صراحة قبل التنفيذ.",
    );
  }
  try {
    await deps.requireOwner(params.userId, params.businessId);
  } catch {
    throw new ChangeNumberError(
      "CHANGE_NUMBER_OWNER_ONLY", 403,
      "تغيير رقم واتساب متاح لمالك النشاط فقط.",
    );
  }
  if (inFlight.has(params.businessId)) {
    throw new ChangeNumberError(
      "CHANGE_NUMBER_IN_PROGRESS", 409,
      "فيه تغيير رقم شغّال دلوقتي. استنى لحد ما يخلص وتحقق من الحالة.",
    );
  }
  inFlight.add(params.businessId);
  try {
    return await runChange(params, phone, deps);
  } finally {
    inFlight.delete(params.businessId);
  }
}

async function runChange(
  params: { businessId: string; userId: string; cancelInProgress?: boolean; rollback?: boolean },
  phone: string,
  deps: ChangeNumberDeps,
): Promise<ChangeNumberResult> {
  const connection = await deps.ensureConnection(params.businessId);
  const accountKey = connection.externalAccountKey;
  if (!accountKey) {
    throw new ChangeNumberError(
      "CHANGE_NUMBER_RUNTIME_UNAVAILABLE", 503,
      "اتصال واتساب غير مهيأ حاليًا. حاول بعد قليل.",
    );
  }
  const previousMaskedPhone = connection.maskedPhone ?? null;
  const newMaskedPhone = maskChangePhone(phone);
  const rollbackInfo = { previousMaskedPhone, previousPhone: null as string | null };

  // Read-only probe first: never start a destructive step blind.
  let status: RuntimeAccountStatus;
  try {
    status = await deps.getStatus(accountKey);
  } catch {
    throw new ChangeNumberError(
      "CHANGE_NUMBER_RUNTIME_UNAVAILABLE", 503,
      "مش قادرين نتحقق من حالة واتساب حاليًا، فمش هنغيّر الرقم. حاول بعد قليل.",
      rollbackInfo,
    );
  }
  rollbackInfo.previousPhone = digitsOf(status.linkedPhone);

  if (PAIRING_IN_PROGRESS_STATES.has(status.state) && !params.cancelInProgress) {
    throw new ChangeNumberError(
      "CHANGE_NUMBER_PAIRING_IN_PROGRESS", 409,
      "فيه ربط شغّال دلوقتي. أكّد إلغاء الربط الجاري الأول لو عايز تغيّر الرقم.",
      rollbackInfo,
    );
  }
  if (
    rollbackInfo.previousPhone === phone ||
    (status.state === "READY" && previousMaskedPhone === newMaskedPhone && !rollbackInfo.previousPhone)
  ) {
    throw new ChangeNumberError(
      "CHANGE_NUMBER_SAME", 409,
      "ده نفس الرقم المربوط حاليًا. اكتب رقمًا مختلفًا.",
      rollbackInfo,
    );
  }

  // A number already linked (or actively linking) in another business must
  // not be taken over. Masks collide, so a mask match is verified against
  // the other runtime's linked identity when available; an active match
  // that cannot be disproven blocks conservatively.
  const others = await deps.listOtherConnections(params.businessId);
  for (const other of others) {
    if (!other.maskedPhone || other.maskedPhone !== newMaskedPhone) continue;
    let provenDifferent = false;
    let provenSame = false;
    if (other.externalAccountKey) {
      try {
        const otherStatus = await deps.getStatus(other.externalAccountKey);
        const linked = digitsOf(otherStatus.linkedPhone);
        if (linked) {
          provenSame = linked === phone;
          provenDifferent = !provenSame;
        }
      } catch {
        // Unverifiable below.
      }
    }
    if (provenSame || (!provenDifferent && (other.isActive || other.status === "ACTIVE"))) {
      throw new ChangeNumberError(
        "CHANGE_NUMBER_IN_USE", 409,
        "الرقم ده مستخدم في نشاط آخر داخل النظام. افصله من النشاط التاني الأول أو استخدم رقمًا مختلفًا.",
        rollbackInfo,
      );
    }
  }

  const auditBase = {
    businessId: params.businessId,
    actorUserId: params.userId,
    entityId: connection.channelConnectionId,
  };
  const auditMeta = (outcome: string, code?: string) => ({
    fromMasked: previousMaskedPhone,
    toMasked: newMaskedPhone,
    outcome,
    rollback: params.rollback === true,
    ...(code ? { code } : {}),
  });
  // Audit before the destructive step; if it cannot be recorded, stop.
  await deps.audit({ ...auditBase, action: "whatsapp.change_number.requested", metadata: auditMeta("requested") });

  // Verified logout when a live session exists, then purge the session from
  // the runtime in every state (unlink alone refuses ERROR/DISCONNECTED).
  if (status.state === "READY" || status.state === "LOGGED_OUT") {
    try {
      await deps.unlink(accountKey);
    } catch (error) {
      const code = error instanceof WhatsAppRuntimeError ? error.code : "";
      if (code === "UNLINK_SEND_BUSY") {
        await deps.audit({ ...auditBase, action: "whatsapp.change_number.failed", metadata: auditMeta("failed", code) }).catch(() => {});
        throw new ChangeNumberError(
          "CHANGE_NUMBER_SEND_BUSY", 409,
          "فيه رسائل لسه بتتبعت من الرقم الحالي. جرب تغيير الرقم بعد انتهاء الإرسال.",
          rollbackInfo,
        );
      }
      // Purge below is authoritative: it logs out, stops and erases auth,
      // and reports completeness. A failed unlink alone does not abort.
    }
  }

  let purge: RuntimePurgeResult;
  try {
    purge = await deps.purge(accountKey);
  } catch {
    purge = { existed: true, complete: false, failures: ["purge request failed"] };
  }
  if (!purge.complete) {
    await deps.audit({ ...auditBase, action: "whatsapp.change_number.failed", metadata: auditMeta("purge_failed") }).catch(() => {});
    throw new ChangeNumberError(
      "CHANGE_NUMBER_PURGE_FAILED", 502,
      "تعذر تطهير جلسة الرقم القديم من المشغّل، فوقفنا قبل ربط الرقم الجديد. تحقق من حالة الاتصال وحاول تاني، أو ارجع لربط الرقم القديم.",
      { ...rollbackInfo, uiState: "ERROR" },
    );
  }

  await deps.updateConnection({
    businessId: params.businessId,
    channelConnectionId: connection.channelConnectionId,
    maskedPhone: newMaskedPhone,
  });

  let started: RuntimeAccountStatus;
  try {
    started = await deps.start(accountKey, {
      runtimeEngine: connection.runtimeEngine,
      rePair: true,
    });
    if (started.state === "ERROR") throw new Error("runtime start error state");
  } catch {
    await deps.audit({ ...auditBase, action: "whatsapp.change_number.failed", metadata: auditMeta("pairing_start_failed") }).catch(() => {});
    throw new ChangeNumberError(
      "CHANGE_NUMBER_PAIRING_FAILED", 502,
      "الجلسة القديمة اتفكت، لكن بدء ربط الرقم الجديد تعذر. الرد التلقائي واقف دلوقتي: حاول الربط تاني أو ارجع لربط الرقم القديم.",
      { ...rollbackInfo, uiState: "NOT_CONNECTED" },
    );
  }

  let pairing: PairingCodeStatus | null = null;
  let pairingWarning: string | null = null;
  if (started.state !== "READY") {
    try {
      pairing = await deps.startPairingCode(accountKey, phone);
    } catch {
      pairingWarning = "تعذر توليد كود الاقتران دلوقتي؛ تقدر تكمل بمسح QR أو تطلب كودًا جديدًا.";
    }
  }

  await deps.audit({ ...auditBase, action: "whatsapp.change_number.started", metadata: auditMeta("pairing_started") }).catch(() => {});

  return {
    uiState: mapUiState(started.state),
    maskedPhone: newMaskedPhone,
    previousMaskedPhone,
    previousPhone: rollbackInfo.previousPhone,
    pairing,
    pairingWarning,
  };
}
