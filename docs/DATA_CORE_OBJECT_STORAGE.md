# Data Core V2 — private object media storage

This opt-in foundation is not connected to runtime uploads, inbox reads, privacy purge or production configuration. Existing local media remains authoritative. No credentials, bucket, cloud account, migration or deletion is provisioned here.

## Adapter contract

- Path-style S3 general-purpose API over HTTPS, one trusted configured endpoint and bucket; fixed drvo-media/v1 prefix plus existing 64-character media key. No request-provided endpoint or redirects.
- AWS Signature Version 4 with a signed payload and SHA-256 checksum for single PUT. If-None-Match: * must be supported and enforced by the provider. A conflict is accepted only after a full matching byte readback, never via an unconditional overwrite. See https://docs.aws.amazon.com/AmazonS3/latest/developerguide/sig-v4-header-based-auth.html and https://docs.aws.amazon.com/AmazonS3/latest/API/API_PutObject.html.
- One immutable caller-owned staged file, maximum 24 MiB, streams in 64 KiB chunks. GET verification counts actual bytes and computes SHA-256. No new permanent local copy, public URL, SDK dependency or resident service. A 30-second per-request deadline limits stalled transfers. On ambiguous results preserve the source; operator reconciliation is required. The adapter has no delete operation.
- A missing object is distinguishable only on an explicit 404. Some providers return 403 when the principal lacks list permissions; this fails closed, never treated as missing.

## Preconditions to production integration

1. Reconcile/rebase the existing media manifest and independent retention proposals (#210 and #212) against current main, resolve migration ordering and verify recoverability via #214. The manifest must record physical backend, object key, byte count, checksum and retention state per tenant. Do not create a parallel message-storage model or infer backend by probing both stores.
2. Choose an approved provider, jurisdiction and private bucket with TLS, blocked public access, least-privilege operator principal, encryption at rest and controlled backup/retention lifecycle. Provider-specific checksum, conditional PUT, read-after-write consistency, permissions, range and error semantics must pass an isolated non-customer fixture test. This adapter is tested using mocks only at this stage; compatibility with a real provider is not established. Provider versioning, object lock and replication need an explicit privacy deletion and retention design before activation.
3. Introduce backend-aware reads, writes, inventory, authorized purge and privacy fences together. Preserve the tenant authorization checks. Continue streaming via the application instead of exposing public object links. Do not hold a database transaction open across a slow remote transfer without a bounded staging/commit design. Handle uncertain commits, orphan references, retry and account deletion explicitly.
4. Start with new uploads only after verified recovery and feature flag rollout. Measure p95 upload/read latency, failures, peak temporary bytes, CPU/RAM, remote egress and cost. Existing files stay readable from the original backend. Migration later must use small resumable batches, verified byte readback, per-tenant locking and compare-and-swap manifest update. Never delete the source copy until the destination and rollback/recovery method are independently verified and deletion is authorized. Avoid indefinite dual writes.
5. Update capacity/reconciliation monitoring to distinguish local temporary data from remote committed data. Validate range reads and purges on both backends before enabling mixed storage. Do not report local space savings until measured.

The current change intentionally leaves every production path unchanged.
