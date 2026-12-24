/**
 * Nightly memory consolidation (pure planning, no DB, no network).
 *
 * Extraction-time planning (planFactOps) prevents most duplicates, but
 * races, owner edits, older rows, and multi-value accumulation still leave
 * an open fact set that drifts: exact duplicates, two contradictory values
 * for a singleton type, promises/complaints that outlived their relevance,
 * and corrupt rows written before a validation fix. Consolidation is the
 * offline pass that closes that drift WITHOUT deleting history: every
 * loser is invalidated (ValidToUtc set, SupersededByID pointing at the
 * winner when one exists), exactly like extraction-time supersede.
 *
 * Idempotency is structural, not remembered state:
 * - The plan is a pure, deterministic function of the open fact set
 *   (stable ordering, lexical id tie-break), so re-planning the same set
 *   yields byte-identical actions.
 * - Applying a plan only closes rows that are still open
 *   (repository guard: ValidToUtc IS NULL), so a crash/restart mid-run —
 *   or two overlapping nightly runs — can never double-close, resurrect,
 *   or change a winner: the second run plans over the surviving set and
 *   finds nothing left to do.
 * - Winners are never modified, so a re-run cannot oscillate between two
 *   values: once the loser is closed it leaves the candidate set forever.
 *
 * Winner rule (contradiction / duplicate): an owner edit always wins over
 * a learned fact; otherwise a confidence lead of >= 0.15 wins; otherwise
 * the newest fact wins (the customer's latest statement), then higher
 * confidence, then lexical id. This encodes "الأحدث/الأعلى ثقة يفوز"
 * without letting a fresh low-confidence guess erase a certain fact, and
 * without letting a stale certain fact erase an explicit correction.
 */

import {
  isCustomerFactType,
  normalizeFactValue,
  screenFactValue,
  SINGLETON_FACT_TYPES,
  type CustomerFact,
  type CustomerFactType,
} from "./customer-facts";

/**
 * Relevance TTL per fact type, from ValidFromUtc. After this a learned
 * fact is closed by consolidation instead of being injected forever.
 * Owner edits are exempt: the owner confirmed them explicitly, so only
 * the owner (or a newer owner edit) retires them.
 */
export const FACT_TTL_DAYS: Record<CustomerFactType, number> = {
  PREFERRED_BRANCH: 365,
  PREFERRED_BARBER: 365,
  USUAL_SERVICE: 270,
  COMMUNICATION_STYLE: 365,
  COMPLAINT_RESOLUTION: 180,
  STANDING_PROMISE: 90,
};

/** Confidence lead that beats recency when picking a contradiction winner. */
export const CONSOLIDATION_CONFIDENCE_LEAD = 0.15;
/** ValidFrom further than this in the future is corrupt, not scheduled. */
export const FACT_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;

export type ConsolidationReason =
  | "duplicate"
  | "contradiction"
  | "expired"
  | "corrupt";

export type ConsolidationAction = {
  /** Open fact being closed. */
  factId: string;
  contactId: string;
  factType: CustomerFactType;
  reason: ConsolidationReason;
  /** Winner the loser is superseded by; null for expiry/corruption. */
  supersededById: string | null;
  /**
   * Instant the validity window closes. Expiry closes at the TTL instant
   * (so factsAsOf stays truthful); every other reason closes at `now`.
   */
  validToUtc: Date;
};

export type ConsolidationStats = {
  scanned: number;
  kept: number;
  duplicatesClosed: number;
  contradictionsClosed: number;
  expiredClosed: number;
  corruptClosed: number;
  /** Contacts with at least one open fact in the scanned set. */
  contacts: number;
};

export type ConsolidationPlan = {
  actions: ConsolidationAction[];
  stats: ConsolidationStats;
};

function isValidDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

/** Why a row can never be trusted/injected, or null when it is sound. */
export function corruptFactReason(
  fact: CustomerFact,
  now: Date,
): string | null {
  if (!fact || typeof fact !== "object") return "not_an_object";
  if (typeof fact.id !== "string" || !fact.id) return "missing_id";
  if (!isCustomerFactType(fact.factType)) return "unknown_fact_type";
  if (typeof fact.value !== "string" || !fact.value.trim()) return "empty_value";
  if (!screenFactValue(fact.value).ok) return "sensitive_or_unusable_value";
  if (
    typeof fact.confidence !== "number"
    || !Number.isFinite(fact.confidence)
    || fact.confidence < 0
    || fact.confidence > 1
  ) {
    return "invalid_confidence";
  }
  if (!isValidDate(fact.validFromUtc)) return "invalid_valid_from";
  if (fact.validFromUtc.getTime() > now.getTime() + FACT_FUTURE_SKEW_MS) {
    return "valid_from_in_future";
  }
  if (fact.validToUtc !== null && !isValidDate(fact.validToUtc)) {
    return "invalid_valid_to";
  }
  return null;
}

/**
 * Winner ordering: negative when `a` should survive over `b`.
 * Owner edit > confidence lead >= 0.15 > newest > confidence > id.
 */
export function compareConsolidationWinners(
  a: CustomerFact,
  b: CustomerFact,
): number {
  const ownerDiff =
    (a.source === "OWNER_EDIT" ? 0 : 1) - (b.source === "OWNER_EDIT" ? 0 : 1);
  if (ownerDiff !== 0) return ownerDiff;
  const confidenceDiff = b.confidence - a.confidence;
  if (Math.abs(confidenceDiff) >= CONSOLIDATION_CONFIDENCE_LEAD) {
    return confidenceDiff;
  }
  const recencyDiff = b.validFromUtc.getTime() - a.validFromUtc.getTime();
  if (recencyDiff !== 0) return recencyDiff;
  if (confidenceDiff !== 0) return confidenceDiff;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function pickWinner(facts: CustomerFact[]): CustomerFact {
  return [...facts].sort(compareConsolidationWinners)[0]!;
}

/**
 * Plan consolidation over one tenant's open facts (any mix of contacts;
 * grouping is per contact + type, so one customer's facts can never close
 * another's). Already-closed rows (validToUtc set) are ignored — they are
 * history, and ignoring them is what makes a re-run a no-op.
 */
export function planMemoryConsolidation(params: {
  facts: CustomerFact[];
  now: Date;
}): ConsolidationPlan {
  const { now } = params;
  const actions: ConsolidationAction[] = [];
  const stats: ConsolidationStats = {
    scanned: 0,
    kept: 0,
    duplicatesClosed: 0,
    contradictionsClosed: 0,
    expiredClosed: 0,
    corruptClosed: 0,
    contacts: 0,
  };
  const input = Array.isArray(params.facts) ? params.facts : [];
  const open = input.filter(
    (fact) => fact && typeof fact === "object" && fact.validToUtc === null,
  );
  stats.scanned = open.length;
  stats.contacts = new Set(open.map((fact) => fact.contactId)).size;

  // 1) Corrupt rows close first and never compete as winners.
  const sound: CustomerFact[] = [];
  for (const fact of open) {
    if (corruptFactReason(fact, now)) {
      actions.push({
        factId: typeof fact.id === "string" ? fact.id : "",
        contactId: fact.contactId,
        factType: fact.factType,
        reason: "corrupt",
        supersededById: null,
        validToUtc: now,
      });
      stats.corruptClosed += 1;
    } else {
      sound.push(fact);
    }
  }

  // 2) Expired learned facts close at their TTL instant. An expired fact
  //    also leaves the winner pool, so a fresh duplicate of an old value
  //    survives on its own instead of being merged into a dead row.
  const live: CustomerFact[] = [];
  for (const fact of sound) {
    const ttlMs = FACT_TTL_DAYS[fact.factType] * 86_400_000;
    const expiresAt = fact.validFromUtc.getTime() + ttlMs;
    if (fact.source !== "OWNER_EDIT" && expiresAt <= now.getTime()) {
      actions.push({
        factId: fact.id,
        contactId: fact.contactId,
        factType: fact.factType,
        reason: "expired",
        supersededById: null,
        validToUtc: new Date(expiresAt),
      });
      stats.expiredClosed += 1;
    } else {
      live.push(fact);
    }
  }

  // 3) Per contact + type: merge exact duplicates (normalized value), then
  //    for singleton types resolve the remaining contradiction to one
  //    winner. Multi-value types (complaint/promise) keep distinct values.
  const groups = new Map<string, CustomerFact[]>();
  for (const fact of live) {
    const key = `${fact.contactId} ${fact.factType}`;
    const group = groups.get(key) ?? [];
    group.push(fact);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const byValue = new Map<string, CustomerFact[]>();
    for (const fact of group) {
      const key = normalizeFactValue(fact.value);
      const same = byValue.get(key) ?? [];
      same.push(fact);
      byValue.set(key, same);
    }
    const representatives: CustomerFact[] = [];
    for (const sameValue of byValue.values()) {
      const winner = pickWinner(sameValue);
      representatives.push(winner);
      for (const loser of sameValue) {
        if (loser.id === winner.id) continue;
        actions.push({
          factId: loser.id,
          contactId: loser.contactId,
          factType: loser.factType,
          reason: "duplicate",
          supersededById: winner.id,
          validToUtc: now,
        });
        stats.duplicatesClosed += 1;
      }
    }
    if (
      representatives.length > 1
      && SINGLETON_FACT_TYPES.has(representatives[0]!.factType)
    ) {
      const winner = pickWinner(representatives);
      for (const loser of representatives) {
        if (loser.id === winner.id) continue;
        actions.push({
          factId: loser.id,
          contactId: loser.contactId,
          factType: loser.factType,
          reason: "contradiction",
          supersededById: winner.id,
          validToUtc: now,
        });
        stats.contradictionsClosed += 1;
      }
      stats.kept += 1;
    } else {
      stats.kept += representatives.length;
    }
  }

  // Deterministic action order (contact, type, fact id) so plans, logs,
  // and partial-apply restarts are reproducible.
  actions.sort((a, b) =>
    a.contactId === b.contactId
      ? a.factType === b.factType
        ? (a.factId < b.factId ? -1 : a.factId > b.factId ? 1 : 0)
        : (a.factType < b.factType ? -1 : 1)
      : (a.contactId < b.contactId ? -1 : 1),
  );
  return { actions, stats };
}

/**
 * Pure apply used by tests and dry-run previews: returns the fact set as
 * it would look after the plan, closing only still-open rows (the same
 * guard the repository enforces in SQL). Applying the same plan twice, or
 * re-planning the result, must change nothing — the idempotency contract.
 */
export function applyConsolidationPlanToFacts(
  facts: CustomerFact[],
  actions: ConsolidationAction[],
): CustomerFact[] {
  const byId = new Map(actions.map((action) => [action.factId, action]));
  return facts.map((fact) => {
    const action = byId.get(fact.id);
    if (!action || fact.validToUtc !== null) return fact;
    return {
      ...fact,
      validToUtc: action.validToUtc,
      supersededById: action.supersededById ?? fact.supersededById,
    };
  });
}

export type ConsolidationReflection = {
  /** Facts closed by consolidation/extraction supersede in the window. */
  closedThisWeek: number;
  /** Of those, closed with a winner link (duplicate/contradiction). */
  supersededThisWeek: number;
  /** Closed with no winner (expiry/corruption/forget). */
  invalidatedThisWeek: number;
  activeFacts: number | null;
  lines: string[];
};

/** Weekly reflection lines for the owner report (generation only). */
export function buildConsolidationReflection(params: {
  closedThisWeek: number;
  supersededThisWeek: number;
  activeFacts: number | null;
}): ConsolidationReflection {
  const invalidatedThisWeek = Math.max(
    0,
    params.closedThisWeek - params.supersededThisWeek,
  );
  const lines: string[] = [];
  if (params.closedThisWeek === 0) {
    lines.push(
      "ذاكرة العملاء مستقرة: لم تُغلق أي حقيقة هذا الأسبوع (لا تكرار ولا تناقض ولا انتهاء).",
    );
  } else {
    lines.push(
      `توحيد الذاكرة أغلق ${params.closedThisWeek} حقيقة هذا الأسبوع: ${params.supersededThisWeek} دُمجت/استُبدلت بفائز (تكرار أو تناقض)، و${invalidatedThisWeek} انتهت صلاحيتها أو أُبطلت.`,
    );
    if (params.supersededThisWeek >= 10) {
      lines.push(
        "تكرار/تناقض مرتفع: راجع جودة الاستخراج أو حدّث حقائق العملاء يدويًا من لوحة التحكم.",
      );
    }
  }
  if (params.activeFacts !== null) {
    lines.push(`الحقائق النشطة حاليًا بعد التوحيد: ${params.activeFacts}.`);
  }
  return {
    closedThisWeek: params.closedThisWeek,
    supersededThisWeek: params.supersededThisWeek,
    invalidatedThisWeek,
    activeFacts: params.activeFacts,
    lines,
  };
}
