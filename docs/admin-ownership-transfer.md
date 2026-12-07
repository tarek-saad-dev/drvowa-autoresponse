# Admin workspace ownership transfer

From Admin > subscriptions, select a workspace and current owner, enter a registered active destination email and customer authorization reference/reason, review the preview, attest that identity and authorization were independently verified, and confirm with the SUPER_ADMIN's own password. No SMTP, Resend, email codes, or dedicated environment secret is needed. The admin must verify both parties and their authorization outside this tool; the attestation is not independent email ownership verification. Do not transfer based solely on an unverified request.

- Same BusinessID; no new dependency, schema, or copied data. Existing membership/session/audit tables are used transactionally.
- Preview fingerprint binds IDs, membership, prior transfer, actor, session, reason, reversal mode and timestamp; it is an optimistic concurrency check, not authentication. Live SUPER_ADMIN role/session, password re-authentication, same-origin and explicit attestation are required. Stale requests expire after 15 minutes.
- Existing single-process rate limits apply; distributed deployments need shared throttling.
- Active inbound integration API keys and valid unused pairing codes block transfer. Arrange a verified credential handover before transferring; no automatic integration disconnection. Existing physical WhatsApp access is not revoked.
- Reversal: select rollback of latest normal transfer and reverse the emails. Restore prior destination role/status; if no prior membership, retain inactive row for audit. Refuse mismatched history or repeated reversal.
- Release gates: typecheck, production build, isolated SQL and access-control tests, verify application DB principal privileges, current service health and recoverable backups. No real customer transfer as a smoke test.
