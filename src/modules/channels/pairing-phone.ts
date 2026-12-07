/** Accept international numbers only. Formatting characters are optional. */
export function normalizePairingPhone(value: string): string | null {
  const digits = value.trim().replace(/[\s()-]/g, "").replace(/^\+/, "");
  return /^[1-9]\d{6,14}$/.test(digits) ? digits : null;
}
