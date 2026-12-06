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
