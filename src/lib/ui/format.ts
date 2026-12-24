/**
 * Single source for number/date formatting in the Arabic client UI.
 *
 * Product rule (ctrl-ux launch pass): western digits (0-9) everywhere in
 * Arabic text. Eastern Arabic digits (٠١٢٣) mixed with western ones made
 * counters misread (e.g. a "5 conversations" badge read as zero), so every
 * locale below pins the Latin numbering system while keeping Arabic month
 * and weekday names.
 */
export const AR_LOCALE = "ar-EG-u-nu-latn";

const countFormat = new Intl.NumberFormat(AR_LOCALE);

/** Format a count/amount with western digits and thousands grouping. */
export function formatCount(value: number): string {
  return countFormat.format(value);
}

/** "5 محادثة" — number and unit in one string so bidi spacing never breaks. */
export function countWithUnit(value: number, unit: string): string {
  return `${formatCount(value)} ${unit}`;
}

/**
 * Mask a phone for secondary display: keep the country prefix and last
 * three digits, hide the middle. Raw numbers must never be a conversation
 * title — the owner scans names, and a full number in RTL text also breaks
 * bidi order. Callers render the result inside <bdi dir="ltr">.
 */
export function maskPhone(phone: string | null | undefined): string | null {
  const raw = phone?.trim();
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 7) return raw;
  const prefix = raw.startsWith("+")
    ? `+${digits.slice(0, 2)}`
    : digits.startsWith("20") && digits.length === 12
      ? "+20"
      : digits.slice(0, 3);
  return `${prefix} ••• ••${digits.slice(-3)}`;
}

/**
 * Conversation/customer title: the saved name when there is one, otherwise
 * a plain "عميل" — never the raw phone. The masked phone is returned
 * separately so the UI can show it as a quiet secondary line.
 */
export function contactDisplay(
  displayName: string | null | undefined,
  phone: string | null | undefined,
): { title: string; maskedPhone: string | null; hasName: boolean } {
  const name = displayName?.trim();
  return {
    title: name || "عميل",
    maskedPhone: maskPhone(phone),
    hasName: Boolean(name),
  };
}

const PHONE_LIKE = /^[+\d][\d\s-]{6,}$/;

/** Some snapshots carry the phone in the name field; treat it as a phone. */
export function isPhoneLike(value: string | null | undefined): boolean {
  return PHONE_LIKE.test(value?.trim() ?? "");
}

export function nameOrCustomer(value: string | null | undefined): string {
  const name = value?.trim();
  return name && !isPhoneLike(name) ? name : "عميل";
}

export function phoneLikeMask(value: string | null | undefined): string | null {
  return isPhoneLike(value) ? maskPhone(value) : null;
}
