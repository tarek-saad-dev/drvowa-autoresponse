# Backup & Restore

## What to back up

1. **SQL Server database** (full + log as appropriate for RPO).
2. **App secrets** (vault / env store) — not in git.
3. **WhatsApp runtime session data** — owned by the runtime service; coordinate separately. Do not copy session files into this repo.

## Before risky changes

- Full DB backup
- Record current migration version (`TblSchemaMigration`)
- Record app deploy SHA

## Restore outline

1. Stop app + AI worker.
2. Restore DB to chosen point-in-time / full backup.
3. Confirm migration version matches the app SHA you will run (or migrate forward).
4. Start app + worker.
5. Validate health and a known business login.

## Notes

- Restoring DB without matching WhatsApp runtime state can leave connections `DISCONNECTED` / needing QR — expected.
- Usage counters and reservations must stay consistent with restored audit events; do not hand-edit counters after restore unless directed by an incident lead.


## Data protection P0 — production requirements

- Operator check: `npm run data:health` (read-only; exit 2 on critical or unknown evidence). The existing AI worker logs one bounded metadata sample per hour by default; disable only with DRVO_DATA_HEALTH_ENABLED=false and an equivalent monitor.
- Targets: full backup every 24h, transaction-log backup every 15min in FULL/BULK_LOGGED recovery; RPO 15min / RTO 60min are targets, not achieved guarantees. SQL metadata is **not** proof of file existence, offsite copy, integrity, backup chain or successful restore.
- Before changing production: inventory existing SQL/host backup jobs, physical backup locations, recovery model and offsite destination. Coordinate with other databases on the same SQL instance. Never change recovery model, shrink/truncate log, overwrite a backup, or delete any prior backup just to recover space.
- Use the existing approved backup principal and scheduler; do not grant the application login server-wide backup/admin rights. Establish a verified encrypted offsite destination and defined expiration first. Proposed retention: 14 daily fulls, 30 days of recoverable log chain as appropriate; actual policy must preserve a complete restore chain and legal holds. Verify checksums and offsite transfer before local expiration.
- Restore into an isolated, uniquely named test database, never over production. Verify full/log sequence, DBCC CHECKDB, schema version, tenant counts and an application read-only smoke test; measure RTO/RPO; expire the test database and temporary files after explicit verification. No customer data in diagnostics.
- Check filesystem of SQL host separately if remote. Keep media, session state and secrets in their own protected backup domains; do not copy active credentials into Git or share logs containing identifiers. Actual media directory and offsite/restore proof require separate verification.
- Alert at 70% / 85% of verified Express data-file limit; do not count log file against the edition's data limit. Unknown major version means unknown cap. Do not increase file size or migrate automatically. Capacity planning must include indexes, derived tables, media, backup and transaction-log headroom.
- Existing message retention requires explicit owner opt-in; no default change or purge of existing tenants. Build a dependency inventory, dry-run preview, tenant isolation regression, and recoverable backup before activating new deletion rules. Never auto-delete unresolved sends or active jobs.
