import type {
  IntegrationToolApproval,
  IntegrationToolDefinition,
  IntegrationToolMode,
} from "./contracts";

/**
 * Explicit allowlist of ERP tools that may ever be exposed to a customer-facing
 * AI (Gemini or Instinct). CRM sync and internal/admin tools (e.g.
 * `customer.list_changes`, `invoice.list_changes`, `catalog.list_services`)
 * must NEVER be callable from customer chats — even if a cached manifest lacks
 * an `audience` field.
 */
export const CUSTOMER_BOT_ALLOWED_TOOLS = new Set<string>([
  "booking.get_upcoming",
  "booking.get_by_code",
  "booking.get_availability",
  "booking.plan",
  "booking.create",
  "booking.cancel",
  "booking.reschedule",
]);

export const PHONE_SCOPED_LOOKUP_AND_MUTATION_TOOLS = new Set<string>([
  "booking.get_upcoming",
  "booking.get_by_code",
  "booking.cancel",
  "booking.reschedule",
]);

export const PHONE_SCOPED_CREATE_TOOLS = new Set<string>(["booking.create"]);

export const UNAUTHORIZED_OTHER_PHONE_REPLY =
  "غير مصرح بالاستعلام أو التعديل على حجوزات رقم آخر. أقدر أساعدك في الحجوزات المسجلة على رقمك الحالي فقط.";

export const UNVERIFIED_CALLER_PHONE_REPLY =
  "مش قادر أتحقق من رقمك الحالي على المحادثة دي، فمش هقدر أراجع أو أعدّل الحجوزات تلقائيًا. ياريت تتواصل مع الاستقبال.";

const ARABIC_DIGIT_MAP: Record<string, string> = {
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
  "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4",
  "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
};

function toAsciiDigits(value: string): string {
  return value.replace(/[٠-٩۰-۹]/g, (ch) => ARABIC_DIGIT_MAP[ch] ?? ch);
}

/**
 * Normalizes a phone string into canonical digits for ownership comparison.
 * Handles Arabic-Indic digits, formatting symbols, leading `00`, and Egyptian
 * local `01XXXXXXXXX` <-> international `201XXXXXXXXX` equivalence.
 */
export function normalizePhoneDigits(raw: unknown): string {
  if (typeof raw !== "string" && typeof raw !== "number") return "";
  let digits = toAsciiDigits(String(raw)).replace(/\D+/g, "");
  if (digits.startsWith("00")) {
    digits = digits.slice(2);
  }
  if (/^01[0125]\d{8}$/.test(digits)) {
    return `20${digits.slice(1)}`;
  }
  return digits;
}

export function phonesMatch(a: unknown, b: unknown): boolean {
  const left = normalizePhoneDigits(a);
  const right = normalizePhoneDigits(b);
  if (!left || !right) return false;
  return left === right;
}

/**
 * Extracts phone numbers mentioned in free-form customer text (supports
 * Arabic-Indic digits, Egyptian mobile numbers, and international formats).
 * Avoids matching ISO dates (`2026-10-28`) or short booking codes.
 */
export function extractPhonesFromText(text: string): string[] {
  if (!text) return [];
  const ascii = toAsciiDigits(text);
  // Remove ISO dates so YYYY-MM-DD is never mistaken for digits.
  const withoutDates = ascii.replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ");
  const matches = withoutDates.match(/(?:\+|00)?\d[\d\s\-()]{8,17}\d/g) ?? [];
  const normalized: string[] = [];
  for (const raw of matches) {
    const digits = normalizePhoneDigits(raw);
    if (digits.length >= 10 && digits.length <= 15) {
      if (!normalized.includes(digits)) {
        normalized.push(digits);
      }
    }
  }
  return normalized;
}

export function messageReferencesOtherPhone(
  text: string,
  verifiedCallerPhone: string | null | undefined,
): boolean {
  const mentioned = extractPhonesFromText(text);
  if (mentioned.length === 0) return false;
  const caller = normalizePhoneDigits(verifiedCallerPhone);
  if (!caller) return true;
  return mentioned.some((phone) => phone !== caller);
}

export function isCustomerBotToolAllowed(tool: Pick<IntegrationToolDefinition, "name" | "audience">): boolean {
  if (tool.audience && tool.audience !== "CUSTOMER_BOT") {
    return false;
  }
  return CUSTOMER_BOT_ALLOWED_TOOLS.has(tool.name);
}

export function filterCustomerBotTools(
  tools: IntegrationToolDefinition[],
  filter?: { mode?: IntegrationToolMode; approval?: IntegrationToolApproval },
): IntegrationToolDefinition[] {
  return tools.filter((tool) => {
    if (!isCustomerBotToolAllowed(tool)) return false;
    if (filter?.mode && tool.mode !== filter.mode) return false;
    if (filter?.approval && tool.approval !== filter.approval) return false;
    return true;
  });
}

export type CustomerToolPolicyResult =
  | { ok: true; sanitizedInput: Record<string, unknown> }
  | {
      ok: false;
      code:
        | "TOOL_NOT_ALLOWED_FOR_CUSTOMER"
        | "CALLER_PHONE_UNVERIFIED"
        | "UNAUTHORIZED_OTHER_PHONE";
      replyText?: string;
    };

/**
 * Enforces DRVO's gatekeeper invariants on every customer-initiated ERP tool call:
 * 1. Tool must be explicitly allowed for customer bots (never CRM sync/internal).
 * 2. Phone-scoped tools require a verified caller phone from the WhatsApp session.
 * 3. Lookups/cancellations/reschedules for any phone other than the caller's own
 *    are explicitly rejected ("غير مصرح").
 * 4. Booking creation is always bound to the caller's verified phone (booking
 *    for someone else stays under the caller's identity/phone, with guest info
 *    preserved in notes).
 */
export function enforceCustomerToolCallPolicy(args: {
  tool: Pick<IntegrationToolDefinition, "name" | "audience">;
  input: Record<string, unknown>;
  verifiedCallerPhone: string | null | undefined;
  verifiedCallerName?: string | null;
}): CustomerToolPolicyResult {
  if (!isCustomerBotToolAllowed(args.tool)) {
    return { ok: false, code: "TOOL_NOT_ALLOWED_FOR_CUSTOMER" };
  }

  const sanitizedInput: Record<string, unknown> = { ...args.input };
  const callerPhone = args.verifiedCallerPhone?.trim() || "";
  const callerDigits = normalizePhoneDigits(callerPhone);

  if (PHONE_SCOPED_LOOKUP_AND_MUTATION_TOOLS.has(args.tool.name)) {
    if (!callerDigits) {
      return {
        ok: false,
        code: "CALLER_PHONE_UNVERIFIED",
        replyText: UNVERIFIED_CALLER_PHONE_REPLY,
      };
    }

    const candidatePhones = [sanitizedInput.phone, sanitizedInput.customerPhone]
      .filter((v) => typeof v === "string" || typeof v === "number")
      .map((v) => String(v).trim())
      .filter(Boolean);

    for (const candidate of candidatePhones) {
      if (!phonesMatch(candidate, callerPhone)) {
        return {
          ok: false,
          code: "UNAUTHORIZED_OTHER_PHONE",
          replyText: UNAUTHORIZED_OTHER_PHONE_REPLY,
        };
      }
    }

    delete sanitizedInput.customerPhone;
    sanitizedInput.phone = callerPhone;
    return { ok: true, sanitizedInput };
  }

  if (PHONE_SCOPED_CREATE_TOOLS.has(args.tool.name)) {
    if (!callerDigits) {
      return {
        ok: false,
        code: "CALLER_PHONE_UNVERIFIED",
        replyText: UNVERIFIED_CALLER_PHONE_REPLY,
      };
    }

    const rawCustomer =
      sanitizedInput.customer && typeof sanitizedInput.customer === "object" && !Array.isArray(sanitizedInput.customer)
        ? { ...(sanitizedInput.customer as Record<string, unknown>) }
        : {};

    const requestedName =
      typeof rawCustomer.name === "string" ? rawCustomer.name.trim() : "";
    const callerName = args.verifiedCallerName?.trim() || "";

    // Booking for someone else stays under the caller's verified phone (and
    // caller's name when available), while preserving the guest name in notes.
    if (callerName && requestedName && requestedName !== callerName) {
      const existingNotes =
        typeof sanitizedInput.notes === "string" ? sanitizedInput.notes.trim() : "";
      const guestNote = `حجز لصالح: ${requestedName}`;
      sanitizedInput.notes = existingNotes
        ? `${existingNotes} | ${guestNote}`
        : guestNote;
      rawCustomer.name = callerName;
    } else if (!requestedName && callerName) {
      rawCustomer.name = callerName;
    }

    rawCustomer.phone = callerPhone;
    sanitizedInput.customer = rawCustomer;
    return { ok: true, sanitizedInput };
  }

  return { ok: true, sanitizedInput };
}
