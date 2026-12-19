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

## Phase 4A — canonical persistent media manifest (draft; schema rollout gated)
- Current one-attachment-per-message model does not need a second table or duplicate payload. Existing MediaStorageKey, MediaMimeType, MediaFileName and MediaSizeBytes remain authoritative metadata. Add nullable binary(32) MediaSha256 (32 bytes), MediaStoredAtUtc and MediaExpiredAtUtc. No index or bulk backfill yet.
- Record actual streaming SHA-256 and storage timestamp in the same tenant-scoped transaction as the published object reference. Never infer hashes from storage keys. Existing rows have unknown integrity evidence, not verified hashes. Existing duplicates remain compatible; do not re-read old media on every request.
- MediaExpiredAtUtc is an independent future tombstone, not a TTL job. Upload, download and mirror metadata updates refuse expired media; no process sets this field in this phase. Full authorized content purge clears checksum and storage timestamp. PrivacyPurgedAtUtc continues to prevent full-content reappearance.
- A null MediaExpiredAtUtc is not consent to retention. No deletion, migration of objects, new storage bucket, independent expiry activation or claim that local files are backed up. A future batch must clear references and hash atomically with tombstone and queue deletion, protect active jobs and re-check policy under the privacy lock.
- Rollout: first verify recoverable SQL and media backup, coordinate migration 117 in #205 before 118, run isolated real-SQL and media route tests, then verify app/worker compatibility. Never rollback by dropping columns; previous code can still read existing keys, but must not be used after independent expiry is activated without a compatible fence.
- Next: bounded checksum backfill/verification with stable object identity and scoped CAS, quota accounting, and local/object provider location metadata after migration design. Do not represent the existing bounded inventory as full coverage.

## Phase 4B — tenant storage budget planning
- Reuse existing OWNER-only retention preview totals. Client-side pure evaluator gives 1/5/10/25/50 GiB hypothetical budgets and 80%/95%/100% thresholds, current vs hypothetical after retention. No extra SQL, polling, persistent counter, billing or enforcement. Unknown media sizes cannot be treated as spare capacity. Defaults are planning only; no change to existing entitlements.
- Logical content sizes are not physical disk consumption, deduplicated object sizes, total tenant SQL allocation or verified deletion savings. Do not enforce limits using this preview. Actual quota admission must reserve bytes atomically across concurrent uploads, reconcile with committed objects and release only completed/expired reservations, protect text ingestion and avoid resends. Design after manifest and durable recovery; no silent deletion or rejection of existing customer traffic.


## Coordinated release acceptance (draft; no production authorization)

Current candidate #217 consolidates #205, #210 and #212; do not deploy those separately. Migration 117 is now included ahead of 118–124. Validate the combined candidate and do not merge superseded drafts. #214 contains the separate backup/recovery work; the production deploy gate in current main is not verified recovery evidence. Do not merge schema-changing candidates until an approved coordinated production SQL/media restore has been demonstrated, migrations have been rehearsed on an isolated restored copy, and the actual deploy path has been checked against the recovery evidence gate. The WhatsApp runtime session checkpoint has a separate release in whatsapp-bot #23; coordinate without starting a second active session.

| Acceptance gate | Evidence required |
| --- | --- |
| Source and release | Exact immutable candidate SHA, all required CI green, no migration duplicates/gaps or version conflicts, #117 resolved and ordered |
| Recovery | Approved encrypted offsite SQL and media backup, independent readback and isolated restore, DBCC, application read-only smoke, reconciliation, measured RPO/RTO, documented runtime/secret recovery |
| Performance | Synthetic CI baseline plus isolated production-sized replay; SQL actual plans, logical reads, CPU, memory, disk, concurrency and p95/p99 with adequate sample count; compare to measured baseline |
| Compatibility | Current local root unchanged, existing keys and sessions preserved, authorized tenant read and range, duplicate/upload retry, legacy retention/reset behavior and billing regression |
| Capacity | Before/after disk/DB/log sizes, measured index cost, no duplicate persistent workspace, no unbounded scans or extra daemons |
| Deployment | Approved release sequence, preflight readiness, health probes and designated test tenant, verified rollback without dropping additive columns; cleanup only after verification and recoverable rollback/offsite backups |

**Release scope**: local-compatible manifest, advisory independent retention and budgets, on-demand admin storage views. Keep independent expiry execution, remote publishing/deletion, hard quota admission and automatic orphan deletion inactive. Existing legacy deletion policy is not changed by these new features. No blanket authorization for destructive database operations. If any acceptance gate is missing, halt rather than bypassing it. No production load generation or automatic cleanup as part of benchmark. Do not claim CI or local backup metadata proves production recoverability.

## Consolidated durable delivery foundation

## Phase 2A — durable positive outbound delivery evidence (draft)
- Add one nullable timestamp to the canonical message; no historical backfill and no raw receipt event log. Absent evidence remains unconfirmed; accepted send is not delivery. Existing inbox pagination exposes stored proof; live runtime lookup must not downgrade it.
- Trusted runtime endpoint /api/runtime/whatsapp/outbound-receipts accepts up to 50 exact IDs with observation time. Tenant/channel derived from runtime account key, V7-only, exact binary matching, current outbound nonhistorical messages and privacy views. Missing rows return no accepted ID. Seven-day bounded evidence admission; future skew <=60 seconds. No retry/send action in this endpoint.
- Companion runtime must enqueue only exact recipient-matched positive acknowledgments, durably and with a bounded expiry/retry window; no resend, no receipt fabricated from sendMessage result. Design/test companion before production activation. Verify migration backup/restore, deployment ordering (app first), real handset receipt, restart/reconnect, duplicate receipt, and privacy. No schema rollout before verified recoverable backup.

The combined SQL CI now exercises actual V7 receipt writes, exact provider ID and channel scopes, first-proof preservation, hidden conversation exclusion and canonical inbox reads. The runtime receipt producer is still a separate dependency; no production receipt or delivery guarantee is inferred from these fixtures.

## Recovery consolidation

The reviewed #214 backup/recovery files are included in the unified draft candidate. Install/operate backup tools independently under the approved operator runbook before any app deployment; inclusion in source is not activation. The deploy gate now rejects removed/renamed applied migration files and any non-prefix ledger or unintended gap (048–089 are historically reserved in the repository). Existing no-DB paths remain unchanged. Do not deploy #214 separately as an application release. #25 runtime relay is opt-in and must remain disabled until app migration/endpoint and live test are verified. #23 checkpoint draft must be reconciled against current runtime main. The existing in-place npm ci/build deploy path still requires a verified, isolated release/rollback plan before production acceptance; CI cannot prove it.

## Isolated release preparation

See docs/DRVO_ISOLATED_RELEASE.md for the build-only staging command and tested pointer transaction foundation. Neither changes the live deployment path. The existing /api/health?ready=1 can return HTTP 200 with database down; positive JSON readiness is required. Host topology, externalized durable state, recovery proof and actual service rollback still require operator verification.

## Receipt HTTP acceptance

The existing isolated CRM HTTP workflow also runs a receipt contract spec against the actual Next route and disposable SQL database, using a synthetic bearer token and three synthetic tenants sharing a provider ID. It tests missing/wrong bearer, strict body schema and byte/batch limits, partial exact acceptedIds, replay preserving first evidence, inbound exclusion and removed-contact/tenant isolation. Reuses the existing Next server and SQL container, no new service or dependency. A synthetic sender implements the documented wire shape; the companion runtime's actual reporter is tested separately over a local HTTP fixture. These complementary tests do not constitute a direct two-repository live integration or real WhatsApp delivery proof.

## Storage administration browser acceptance

The existing ephemeral CRM/receipt workflow installs Chromium on its disposable runner and exercises the actual Next admin UI against `crm_ephemeral_ci`. The test checks normal and billing-admin denial at the API, real synthetic SUPER_ADMIN session, no storage queries initiated by page opening/selection, real budget change and stale CAS rejection, isolation of a second synthetic tenant, explicit integrity unavailable state, and containment of the storage sections at a 390px viewport. No production role grants, browser mocks, cloud credentials, new resident service or customer records. The prior workflow's unnecessary VPS SSH secret expression is removed; isolation depends on the hard-coded local disposable SQL target and CI guards, not on presence of production credentials. Browser assertions are automated functional/layout checks, not human visual approval or a production rollout. The existing runner limit increases from 20 to 25 minutes to accommodate a single ephemeral Chromium installation; test/browser/SQL state expires with the runner.

## Final review — browser runner correction

The first browser CI run at 7d57f30 failed before browser execution: ubuntu-latest resolved to Ubuntu 26.04, unsupported by the locked Playwright Chromium installer. Validate PR and Group Finance also stopped at two TypeScript errors where the optional baseURL was used as a required Origin header. Pin only the browser/HTTP job to ubuntu-24.04 and use an explicit fail-closed loopback baseURL guard that narrows the type. No browser version bump, dependency expansion, TLS bypass or production change. Re-run all five workflows on the corrected exact head; neither prior passing checks nor the corrected source alone constitutes browser acceptance.

### Release closure checklist

| Gate | Review scope |
| --- | --- |
| Exact source | App #217 and runtime #25 each all required checks passing on their current immutable heads; compare current main before any merge. Superseded #205/#210/#212/#214 and runtime #23 are not separate releases. |
| Browser | Real Chromium acceptance on disposable SQL; verify role denial, budget CAS, no implicit storage scans and mobile containment. Human visual approval remains separate. |
| Local-compatible release | Migrations 117–124, local media manifest, advisory budget/retention, on-demand scans. Keep hard quota, independent expiration execution, remote publication/migration/deletion and automatic orphan cleanup inactive. |
| Runtime compatibility | App endpoint/schema first; opt-in V7 receipt reporter only after designated account verification. No real handset delivery proof from CI. |
| Production | Confirm actual recoverable rollback and recovery evidence before schema change, externalize durable media path without moving data blindly, prove staged build and service cutover, health JSON database up, existing jobs and tenant isolation. |
| Cleanup | Verify dependencies, rollback and health before removing any obsolete artifact. Never remove active files or data. Measure actual disk delta, do not count planned savings as achieved. |

The PRs stay draft and unmerged while these gates are incomplete. Development/CI may continue independently of the operator recovery decision. No production release authorization is inferred from CI.

Browser/HTTP rerun at 1b40005 on Ubuntu 24.04 passed browser installation, CRM and real receipt HTTP, and reached the actual storage page. The tenant usage GET succeeded with no-store and zero synthetic usage; the exact Arabic label selector for the nested select did not resolve. Separate explicit label/ID associations using React useId provide stable accessible control names; browser assertions now use the exact named combobox and textbox, without bypassing any acceptance steps. Full browser acceptance still requires a successful rerun. Group Finance independently failed again during the external Google Cairo font build; do not treat the intermittent external font failure as resolved by this UI fix.

### Deterministic Cairo build

The repeated Group Finance failure is in the Next Google Cairo font resolver, unrelated to storage or finance logic. Replace the root next/font/google import with the official Fontsource Cairo variable weight stylesheet and keep the existing `--font-cairo` design token. Exact package `@fontsource-variable/cairo@5.3.0` (OFL-1.1) has a pinned SHA-512 lock entry, with no additional application service. Documentation: https://fontsource.org/fonts/cairo/install. The npm registry was unavailable from the review environment; the integrity value was cross-checked against the original public tscaps pnpm lock and must be independently validated by npm ci against the official registry tarball in CI. This is a narrowly scoped asset dependency, not a claim that the lock or visual appearance has already been validated. Variable weight CSS preserves the Cairo family and weights while eliminating build-time Google Fonts calls. The browser acceptance test also checks actual loaded Cairo faces for mixed Arabic/Latin text. Measure built asset sizes and visually review both scripts before release. No production install or font file duplication performed.
