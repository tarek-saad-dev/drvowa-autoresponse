/** Pairing wait budget applies even if the page opens during an existing startup. */
export const PAIRING_WAIT_MS = 90_000;
export function pairingNeedsWait(state: string | null | undefined, hasQr: boolean, active: boolean): boolean {
  if (state === "READY" || state === "RUNTIME_DISABLED" || hasQr) return false;
  return active || state === "STARTING" || state === "CONNECTING" || state === "QR_REQUIRED";
}
export function pairingWaitDeadline(previous: number, waiting: boolean, now: number): number {
  return waiting ? previous || now + PAIRING_WAIT_MS : 0;
}
export const PAIRING_WAIT_MESSAGE = "الاتصال أخد وقت أطول من المعتاد. تحقق من الحالة أو جرّب الربط مرة تانية.";
