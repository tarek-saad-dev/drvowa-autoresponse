/**
 * Pure view helpers for the admin customer-detail page.
 * Kept DB-free so they can be unit-tested directly.
 */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isBusinessId(value: string): boolean {
  return UUID_PATTERN.test(value.trim());
}

export type ActivityCandidate = {
  at: Date | null;
  /** Arabic source label, e.g. "آخر استخدام مسجل". */
  source: string;
};

export type LastActivity = { at: Date; source: string };

/**
 * Last observed activity = the newest timestamp among the bounded sources
 * the detail page reads (usage events, AI provider calls, WhatsApp
 * connection updates). It is an operational signal, not a presence state.
 */
export function pickLastActivity(
  candidates: ActivityCandidate[],
): LastActivity | null {
  let best: LastActivity | null = null;
  for (const candidate of candidates) {
    if (!candidate.at || !Number.isFinite(candidate.at.getTime())) continue;
    if (!best || candidate.at.getTime() > best.at.getTime()) {
      best = { at: candidate.at, source: candidate.source };
    }
  }
  return best;
}

export const USAGE_EVENT_LABELS: Record<string, string> = {
  AI_REPLY_GENERATED: "ردود AI مولّدة",
  WHATSAPP_OUTBOUND_MESSAGE: "رسائل واتساب صادرة",
};

export function usageEventLabel(eventType: string): string {
  return USAGE_EVENT_LABELS[eventType] ?? eventType;
}
