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

## Phase 2A — durable positive outbound delivery evidence (draft)
- Add one nullable timestamp to the canonical message; no historical backfill and no raw receipt event log. Absent evidence remains unconfirmed; accepted send is not delivery. Existing inbox pagination exposes stored proof; live runtime lookup must not downgrade it.
- Trusted runtime endpoint /api/runtime/whatsapp/outbound-receipts accepts up to 50 exact IDs with observation time. Tenant/channel derived from runtime account key, V7-only, exact binary matching, current outbound nonhistorical messages and privacy views. Missing rows return no accepted ID. Seven-day bounded evidence admission; future skew <=60 seconds. No retry/send action in this endpoint.
- Companion runtime must enqueue only exact recipient-matched positive acknowledgments, durably and with a bounded expiry/retry window; no resend, no receipt fabricated from sendMessage result. Design/test companion before production activation. Verify migration backup/restore, deployment ordering (app first), real handset receipt, restart/reconnect, duplicate receipt, and privacy. No schema rollout before verified recoverable backup.
