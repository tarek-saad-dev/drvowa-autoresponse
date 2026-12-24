/**
 * Nightly customer-memory consolidation (offline job, cron-runnable).
 *
 * Usage:
 *   npm run ai:memory-consolidate                  # dry-run, all tenants
 *   npm run ai:memory-consolidate -- --apply       # apply, all tenants
 *   npm run ai:memory-consolidate -- <BUSINESS_UUID> --apply
 *
 * Dry-run is the default: without --apply nothing is written. Applying is
 * idempotent and restart-safe (guarded closes, deterministic plan), so a
 * cron overlap or a killed run is safe to simply re-run. Output is counts
 * only — no fact values, contact ids beyond failure counts, or tenant data.
 * Exit code 2 when any tenant was unavailable or any contact failed, so
 * cron monitoring can alert without parsing stdout.
 */
import { closePool } from "../src/lib/db";
import { runNightlyMemoryConsolidation } from "../src/modules/ai/memory-consolidation-service";

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const positional = args.filter((arg) => arg !== "--apply");
  if (
    positional.length > 1
    || (positional.length === 1
      && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        positional[0]!,
      ))
  ) {
    throw new Error(
      "Usage: ai:memory-consolidate [BUSINESS_UUID] [--apply]",
    );
  }

  const results = await runNightlyMemoryConsolidation({
    dryRun: !apply,
    businessIds: positional.length === 1 ? positional : undefined,
  });

  let problems = 0;
  for (const result of results) {
    if (!result.available || result.failedContacts.length > 0) problems += 1;
    console.log(
      JSON.stringify({
        mode: apply ? "apply" : "dry-run",
        businessId: result.businessId,
        available: result.available,
        truncated: result.truncated,
        scanned: result.stats.scanned,
        kept: result.stats.kept,
        contacts: result.stats.contacts,
        duplicates: result.stats.duplicatesClosed,
        contradictions: result.stats.contradictionsClosed,
        expired: result.stats.expiredClosed,
        corrupt: result.stats.corruptClosed,
        plannedActions: result.plannedActions,
        closed: result.closed,
        alreadyClosed: result.alreadyClosed,
        failedContacts: result.failedContacts.length,
      }),
    );
  }
  console.log(
    JSON.stringify({ tenants: results.length, problemTenants: problems }),
  );
  if (problems > 0) process.exitCode = 2;
}

main()
  .catch((error) => {
    console.error(
      "memory consolidation failed:",
      error instanceof Error ? error.name : "UNKNOWN",
    );
    process.exitCode = 1;
  })
  .finally(() => closePool());
