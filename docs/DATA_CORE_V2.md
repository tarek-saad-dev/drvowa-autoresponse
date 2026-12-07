# DRVO Data Core V2 — phase 1: compatible media I/O

## Invariants
- Existing TblMessage stays canonical. MediaStorageKey remains SHA-256(channelConnectionId + ":" + providerMessageId); old files stay readable. No new database, dependency, table or bucket in this phase.
- Only existing authenticated tenant/channel checks and privacy views authorize media. Files are private. No global content dedup across tenants.
- Keep existing 24 MiB cap and MIME allowlist; streaming validates actual length and computes a checksum (not yet persisted). It does not assert file-content MIME detection or malware scanning.
- At most 8 staged uploads per process; 60 second upload deadline; byte-based streaming backpressure. No full-file read/write buffers in the SaaS endpoints. Provider-side Baileys media download buffering is out of scope.
- Stage outside SQL transaction; keep existing tenant privacy lock and final DB recheck; atomic no-overwrite publication inside the existing transaction. On an uncertain DB outcome, do not delete a published file or overwrite a prior object. A preexisting unreferenced final object can be reattached only on exact size and SHA-256 match with the same retry; a mismatch returns 409 for reconciliation instead of overwriting. Directory entry is synced before committing the SQL reference. No automatic orphan or stale stage deletion in this phase.
- Authorized purge uses same validated local path adapter and current privacy lock/reference check. Do not enable any retention policy or change root automatically.
- Downloads stream a single byte range for audio/video; malformed or multiple ranges return 416. Existing media URLs and authorization remain unchanged.

## Rollout gates
1. Inventory actual runtime media root, files vs references and backup/restore proof; current env may use app-relative fallback. No move, deletion, or switch of root during this phase.
2. CI: typecheck, build, regression tests and synthetic fixture media tests. Verify tenant privacy/visibility, existing path, interrupted uploads, duplicate requests, range requests, and local filesystem space before production enablement.
3. Rollback: previous code reads exactly the same key/path; no schema migration. No automatic re-upload or deletion.
4. Next: durable media state/manifest and reconciliation (including abandoned stage directories), tenant quotas, independent text/media expiration, bounded provider media queue and configured persistent root. Only then introduce private object-storage adapter with copy/verify/cutover and recoverable offsite backup. Do not implement dual writes unless justified by a measured migration need.
5. Confirm actual deployment and authenticated media playback with a designated test tenant. Synthetic tests are not live proof.

## Outstanding data inventory
Message content/metadata, conversations, runtime inbound receipt, outbound observation, AI reply job, Pulse signal/assessment/scan, CRM activity, integration event log, usage reservation/events, billing and media purge queue must be inventoried before retention changes. Protect unresolved operations, billing records, active credentials, and all tenant boundaries. Existing backup/retention risks remain separate P0.

## Phase 3A — independent retention planning (read-only)
- Extend existing OWNER-only retention GET with an explicitly requested pair of previewTextDays/previewMediaDays. Same allowed durations, 90/30 as UI planning defaults, no policy save, no schema migration, no purge.
- Count physical retained message content, including hidden records. Text is logical SQL text byte length; media is reference count and declared bytes, with unknown sizes reported. Not physical disk savings, not proof of file presence, not deletion eligibility, no backup implications. Historical age uses provider time when present and no later than stored time; fallback is reported. Existing policy still uses stored time and remains unchanged.
- Tenant/channel scope and four previews per minute per business using existing in-process rate limiter. One aggregate query on request only; no polling or background scan. Benchmark index use and scan duration at scale before higher-volume rollout.
- Next: independent persisted policy, explicit consent, expiry eligibility and active-operation safeguards, durable media tombstone to prevent reimport, per-tenant bounded batches, recovery tests and backup verification. Do not activate deletion from preview.

## Phase 3B — media reference reconciliation inventory
- Run `npm run data:media-audit` from the live application working directory with its approved environment, as the service user. Operator-only, read-only, no new timer, no repair/delete switch. No names, keys, paths, message content or tenant identifiers in report. Exit 2 means review required or unavailable.
- Compare up to 2,000 physical SQL message references (including hidden references) with the configured local root, and up to 2,000 filesystem entries with all SQL message references in batches of 100. Dedicated connection, short timeout and low deadlock priority. Report missing/mismatched references, unreferenced files, old staging directories and unknown entries. No full file reads; declared size vs stat is not integrity proof. A missing or symlink root is unavailable, not an empty store.
- This is a bounded, non-atomic sample; concurrent publish/commit may create transient unreferenced objects. A 24h age is a diagnostic signal, never a deletion decision. Truncation explicitly means coverage incomplete; scale with an indexed durable manifest and keyset inventory rather than repeating full scans. Do not schedule frequent scans or enable cleanup until root, ownership, all writer dependencies and backup/restore are verified.
- Next gate: identify actual persistent media root and compare reference/file evidence before moving data. No existing objects or pending uploads are changed by this phase.

## Phase 4B — tenant storage budget planning
- Reuse existing OWNER-only retention preview totals. Client-side pure evaluator gives 1/5/10/25/50 GiB hypothetical budgets and 80%/95%/100% thresholds, current vs hypothetical after retention. No extra SQL, polling, persistent counter, billing or enforcement. Unknown media sizes cannot be treated as spare capacity. Defaults are planning only; no change to existing entitlements.
- Logical content sizes are not physical disk consumption, deduplicated object sizes, total tenant SQL allocation or verified deletion savings. Do not enforce limits using this preview. Actual quota admission must reserve bytes atomically across concurrent uploads, reconcile with committed objects and release only completed/expired reservations, protect text ingestion and avoid resends. Design after manifest and durable recovery; no silent deletion or rejection of existing customer traffic.
