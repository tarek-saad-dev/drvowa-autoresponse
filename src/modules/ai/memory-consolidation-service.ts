/**
 * Nightly consolidation runner: plan (pure) + apply per contact.
 *
 * Operational contract:
 * - Runnable from cron via scripts/memory-consolidation.ts
 *   (`npm run ai:memory-consolidate -- --apply`); dry-run is the default
 *   there, this service takes the explicit flag.
 * - Fail-open per contact and per tenant: one contact's DB error is
 *   recorded and the run continues; a missing table (migration 120 not
 *   applied) reports the tenant unavailable instead of crashing the job.
 *   Consolidation must never be able to take down the reply path — it
 *   runs offline and only closes fact rows.
 * - Restart-safe: applying is guarded per row (ValidToUtc IS NULL) and
 *   planning is deterministic, so killing the job mid-run and re-running
 *   it converges to the same final set with no double-close. There is no
 *   run-state table to get out of sync.
 * - Bounded: at most MAX_CONSOLIDATION_FACTS_PER_RUN open facts per
 *   tenant per night; `truncated` in the result says the cap was hit and
 *   tomorrow's run continues (oldest contacts first).
 */

import type { CustomerFact } from "./customer-facts";
import {
  applyConsolidationActions,
  listBusinessIdsWithOpenFacts,
  listOpenFactsForConsolidation,
  MAX_CONSOLIDATION_FACTS_PER_RUN,
  type ApplyConsolidationResult,
} from "./customer-fact-repository";
import {
  planMemoryConsolidation,
  type ConsolidationAction,
  type ConsolidationStats,
} from "./memory-consolidation";

export type ConsolidationDeps = {
  listOpenFacts: (params: {
    businessId: string;
    limit?: number;
  }) => Promise<CustomerFact[]>;
  applyActions: (params: {
    businessId: string;
    contactId: string;
    actions: ConsolidationAction[];
  }) => Promise<ApplyConsolidationResult>;
  listBusinessIds?: () => Promise<string[]>;
  now?: () => Date;
};

export type ConsolidationRunResult = {
  businessId: string;
  dryRun: boolean;
  /** False when the tenant's facts could not be read at all. */
  available: boolean;
  truncated: boolean;
  stats: ConsolidationStats;
  plannedActions: number;
  closed: number;
  alreadyClosed: number;
  failedContacts: string[];
};

const EMPTY_STATS: ConsolidationStats = {
  scanned: 0,
  kept: 0,
  duplicatesClosed: 0,
  contradictionsClosed: 0,
  expiredClosed: 0,
  corruptClosed: 0,
  contacts: 0,
};

export async function runMemoryConsolidationForBusiness(
  params: { businessId: string; dryRun?: boolean; limit?: number },
  deps: ConsolidationDeps,
): Promise<ConsolidationRunResult> {
  const dryRun = params.dryRun === true;
  const limit = params.limit ?? MAX_CONSOLIDATION_FACTS_PER_RUN;
  const base: ConsolidationRunResult = {
    businessId: params.businessId,
    dryRun,
    available: true,
    truncated: false,
    stats: { ...EMPTY_STATS },
    plannedActions: 0,
    closed: 0,
    alreadyClosed: 0,
    failedContacts: [],
  };

  let facts: CustomerFact[];
  try {
    facts = await deps.listOpenFacts({ businessId: params.businessId, limit });
  } catch {
    // Pre-migration database or DB outage: report, never throw into cron
    // as an unhandled crash that masks other tenants' results.
    return { ...base, available: false };
  }
  base.truncated = facts.length >= limit;

  const plan = planMemoryConsolidation({
    facts,
    now: (deps.now ?? (() => new Date()))(),
  });
  base.stats = plan.stats;
  base.plannedActions = plan.actions.length;
  if (dryRun || plan.actions.length === 0) return base;

  // Apply per contact: one transaction each, so a failure (or a kill)
  // leaves whole contacts consolidated and the rest untouched for the
  // next run — never a half-merged contact.
  const byContact = new Map<string, ConsolidationAction[]>();
  for (const action of plan.actions) {
    const list = byContact.get(action.contactId) ?? [];
    list.push(action);
    byContact.set(action.contactId, list);
  }
  for (const [contactId, actions] of byContact) {
    try {
      const applied = await deps.applyActions({
        businessId: params.businessId,
        contactId,
        actions,
      });
      base.closed += applied.closedIds.length;
      base.alreadyClosed += applied.alreadyClosedIds.length;
    } catch {
      base.failedContacts.push(contactId);
    }
  }
  return base;
}

/** All tenants holding open facts; one tenant's failure never stops rest. */
export async function runNightlyMemoryConsolidation(
  params: { dryRun?: boolean; businessIds?: string[] } = {},
  deps: ConsolidationDeps = defaultConsolidationDeps(),
): Promise<ConsolidationRunResult[]> {
  let businessIds = params.businessIds;
  if (!businessIds) {
    try {
      businessIds = await (deps.listBusinessIds
        ?? listBusinessIdsWithOpenFacts)();
    } catch {
      return [];
    }
  }
  const results: ConsolidationRunResult[] = [];
  for (const businessId of businessIds) {
    results.push(
      await runMemoryConsolidationForBusiness(
        { businessId, dryRun: params.dryRun },
        deps,
      ),
    );
  }
  return results;
}

export function defaultConsolidationDeps(): ConsolidationDeps {
  return {
    listOpenFacts: listOpenFactsForConsolidation,
    applyActions: applyConsolidationActions,
    listBusinessIds: listBusinessIdsWithOpenFacts,
  };
}
