/** Accept Egyptian local mobile numbers and explicit international E.164 numbers. */
export function normalizeLiveTestPhone(value: string): string | null {
  const input = value.trim().replace(/[\u0660-\u0669]/g, c => String(c.charCodeAt(0) - 0x660))
    .replace(/[\u06f0-\u06f9]/g, c => String(c.charCodeAt(0) - 0x6f0));
  if (!input) return null;
  const compact = input.replace(/[\s()-]/g, "");
  const international = /^01[0125]\d{8}$/.test(compact)
    ? "+2" + compact
    : compact.startsWith("00") ? "+" + compact.slice(2) : compact;
  if (!/^\+[1-9]\d{7,14}$/.test(international)) return null;
  if (international.startsWith("+20") && !/^\+201[0125]\d{8}$/.test(international)) return null;
  return international;
}
