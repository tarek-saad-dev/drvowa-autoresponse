import type { KnowledgeItem } from "@/types/domain";

/**
 * Milestone 2 validity rules — pure and shared by retrieval, the review
 * query mirror, and the dashboard. An item may be used in a reply only
 * when it is active, ACTIVE, inside its validity window, and not
 * superseded by another item in the same set. Expired/superseded rows
 * stay in the table (history); they are filtered here, never deleted.
 */

export const KNOWLEDGE_ALIASES_MAX = 20;
export const KNOWLEDGE_ALIAS_MAX_LENGTH = 100;

function toTime(value: Date | string | null | undefined): number | null {
  if (value == null) return null;
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

/** Trim, drop empties, dedupe (case-insensitive), cap count/length. */
export function normalizeAliases(
  aliases: readonly string[] | null | undefined,
): string[] {
  if (!aliases) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of aliases) {
    const alias = raw.trim().slice(0, KNOWLEDGE_ALIAS_MAX_LENGTH);
    if (!alias) continue;
    const key = alias.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(alias);
    if (result.length >= KNOWLEDGE_ALIASES_MAX) break;
  }
  return result;
}

/** Parse the AliasesJson column defensively; bad data reads as []. */
export function parseAliasesJson(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return normalizeAliases(
      parsed.filter((entry): entry is string => typeof entry === "string"),
    );
  } catch {
    return [];
  }
}

export function serializeAliases(
  aliases: readonly string[] | null | undefined,
): string | null {
  const normalized = normalizeAliases(aliases);
  return normalized.length > 0 ? JSON.stringify(normalized) : null;
}

/**
 * True when the item may be used at `now`. Bounds are inclusive:
 * validFromUtc <= now <= validToUtc, null = unbounded. An unparseable
 * bound fails closed (treated as not currently valid) only when the raw
 * value was present but invalid.
 */
export function isKnowledgeItemCurrentlyValid(
  item: Pick<
    KnowledgeItem,
    "isActive" | "status" | "validFromUtc" | "validToUtc"
  >,
  now: Date = new Date(),
): boolean {
  if (!item.isActive) return false;
  if ((item.status ?? "ACTIVE") !== "ACTIVE") return false;

  const nowMs = now.getTime();
  if (item.validFromUtc != null) {
    const fromMs = toTime(item.validFromUtc);
    if (fromMs == null || nowMs < fromMs) return false;
  }
  if (item.validToUtc != null) {
    const toMs = toTime(item.validToUtc);
    if (toMs == null || nowMs > toMs) return false;
  }
  return true;
}

/**
 * Filter a set down to items usable right now. Also drops any item that
 * another item in the set supersedes, even if its status was not flipped
 * yet (belt-and-braces against a half-finished supersede).
 */
export function filterCurrentlyValidKnowledge(
  items: KnowledgeItem[],
  now: Date = new Date(),
): KnowledgeItem[] {
  const supersededIds = new Set(
    items
      .map((item) => item.supersedesId)
      .filter((value): value is string => Boolean(value)),
  );
  return items.filter(
    (item) =>
      !supersededIds.has(item.knowledgeItemId)
      && isKnowledgeItemCurrentlyValid(item, now),
  );
}

export type KnowledgeReviewReason = "EXPIRING_SOON" | "EXPIRED" | "REVIEW_DUE";

export type KnowledgeItemDueForReview = {
  item: KnowledgeItem;
  reasons: KnowledgeReviewReason[];
  /** Earliest of validToUtc / reviewAtUtc that triggered the alert. */
  dueAtUtc: Date;
};

/**
 * Pure mirror of the repository review query: active ACTIVE items whose
 * validToUtc falls within `withinDays` (already-expired included) or
 * whose reviewAtUtc is due within the same horizon. Sorted by due date.
 * No message is sent from here; callers decide how to surface it.
 */
export function selectItemsDueForReview(params: {
  items: KnowledgeItem[];
  now?: Date;
  withinDays?: number;
}): KnowledgeItemDueForReview[] {
  const now = params.now ?? new Date();
  const withinDays = params.withinDays ?? 14;
  const horizonMs = now.getTime() + withinDays * 24 * 60 * 60 * 1000;

  const due: KnowledgeItemDueForReview[] = [];
  for (const item of params.items) {
    if (!item.isActive || (item.status ?? "ACTIVE") !== "ACTIVE") continue;

    const reasons: KnowledgeReviewReason[] = [];
    const triggers: number[] = [];

    const validToMs = toTime(item.validToUtc);
    if (validToMs != null && validToMs <= horizonMs) {
      reasons.push(validToMs < now.getTime() ? "EXPIRED" : "EXPIRING_SOON");
      triggers.push(validToMs);
    }
    const reviewMs = toTime(item.reviewAtUtc);
    if (reviewMs != null && reviewMs <= horizonMs) {
      reasons.push("REVIEW_DUE");
      triggers.push(reviewMs);
    }

    if (reasons.length > 0) {
      due.push({
        item,
        reasons,
        dueAtUtc: new Date(Math.min(...triggers)),
      });
    }
  }

  return due.sort((a, b) => a.dueAtUtc.getTime() - b.dueAtUtc.getTime());
}
